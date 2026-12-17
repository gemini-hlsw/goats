/**
 * Creates DOM snippets for the GPP UI.
 * @class
 */
class GPPTemplate {
  #options;

  constructor(options) {
    this.#options = options;
  }

  /**
   * Build the top-level widget DOM.
   * @returns {!HTMLElement} Root container to be appended by the caller.
   */
  create() {
    const container = this.#createContainer();
    const row = Utils.createElement("div", ["row", "g-3", "mb-3"]);

    const col1 = Utils.createElement("div", ["col-12"]);
    const p = Utils.createElement("p", ["mb-0", "fst-italic"]);
    p.textContent =
      "Use the Gemini Program Platform (GPP) to browse your active programs and corresponding observations. Select a program to load its observations and autofill observation details. You can then save the observation on GOATS without changes,  update the observation details and resubmit, or create a new observation for a ToO. Any updates or new observations are saved on GOATS automatically upon submission.";
    col1.append(p);

    const div = Utils.createElement("div");
    div.id = "programObservationsPanelContainer";
    row.append(col1, div);

    // Create form container.
    const formContainer = Utils.createElement("div");
    formContainer.id = "observationFormContainer";
    container.append(row, Utils.createElement("hr"), formContainer);

    return container;
  }

  /**
   * Creates a container element.
   * @returns {HTMLElement} The container element.
   * @private
   */
  #createContainer() {
    const container = Utils.createElement("div");
    return container;
  }
}

/**
 * Handles remote I/O and caches the results.
 * @class
 */
class GPPModel {
  #options;
  #api;
  #userId;
  #targetId;
  #facility;
  // Url specific variables.
  #gppUrl = "gpp/";
  #gppProgramsUrl = `${this.#gppUrl}programs/`;
  #gppObservationsUrl = `${this.#gppUrl}observations/`;
  #gppSaveNormalObservationUrl = `${this.#gppObservationsUrl}save-only/`;
  #gppCreateTooObservationUrl = `${this.#gppObservationsUrl}create-and-save/`;
  #gppUpdateNormalObservationUrl = `${this.#gppObservationsUrl}update-only/`;
  #gppFinderChartsUrl = `${this.#gppUrl}finder-charts/`;
  #gppConfigurationRequestsUrl = `${this.#gppUrl}configuration-requests/`;
  #gppConfigOptionsUrl = `${this.#gppUrl}config-options/`;
  #gppEnumsUrl = `${this.#gppUrl}enums/`;
  #gppPingUrl = `${this.#gppUrl}ping/`;

  // Data-storing maps.
  #normalObservations = new Map();
  // The picked program's allocations and time charge, fetched with its observations.
  #programTime = null;
  #tooConfigurations = new Map();
  // Instrument -> {spectroscopy, imaging}; the observatory options rarely
  // change, so they are fetched once per instrument.
  #configOptions = new Map();
  // What GPP accepts in each choice, generated from its schema.
  #enums = {};
  #programs = new Map();
  #activeObservation;
  #activeProgram;

  constructor(options) {
    this.#options = options;
    this.#api = this.#options.api;
    this.#userId = this.#options.userId;
    this.#facility = this.#options.facility;
    this.#targetId = this.#options.targetId;
  }

  /** Clears every cached observation and active observation. */
  clearObservations() {
    this.#normalObservations.clear();
    this.#programTime = null;
    this.#tooConfigurations.clear();
    this.#activeObservation = null;
  }

  /** Clears every cached program. */
  clearPrograms() {
    this.#programs.clear();
    this.#activeProgram = null;
  }

  /** Clears all cached entities (programs + observations). */
  clear() {
    this.clearPrograms();
    this.clearObservations();
  }

  async getFinderChartDownloadUrl(attachmentId) {
    return await this.#normalizeResponse(() =>
      this.#api.get(`${this.#gppFinderChartsUrl}${attachmentId}/download-url/`),
    );
  }

  async getProgramFinderCharts(programId) {
    return await this.#normalizeResponse(() =>
      this.#api.get(
        `${this.#gppFinderChartsUrl}?program_id=${encodeURIComponent(programId)}`,
      ),
    );
  }
  /**
   * Checks if the GPP backend is reachable by issuing a GET request to the ping endpoint.
   * @returns {Object} An object containing the HTTP status code and a human-readable detail
   * message.
   */
  async isReachable() {
    try {
      const response = await this.#api.get(this.#gppPingUrl);
      return { status: 200, detail: response.detail };
    } catch (error) {
      // Have to unpack the error still.
      const data = await error.json();
      return data;
    }
  }

  /**
   * Creates a new ToO observation.
   * @param {*} formData The form data to submit.
   * @returns {Promise<{status: number, data: Object}>} A response object with status code and
   * response data.
   */
  async createTooObservation(formData) {
    // Append the target ID to the form data.
    formData.append("hiddenGoatsTargetIdInput", this.#targetId);
    formData.append("hiddenProgramIdInput", this.#activeProgram.id)
    return await this.#normalizeResponse(() =>
      this.#api.post(this.#gppCreateTooObservationUrl, formData, {}, false),
    );
  }

  /**
   * Normalize an API call into a consistent structure.
   * @param {() => Promise<any>} requestFn - A function that executes the request.
   * @returns {Promise<{ status: number, data: Object }>}
   */
  async #normalizeResponse(requestFn) {
    try {
      const data = await requestFn();
      return { status: 200, data };
    } catch (error) {
      return await this.#normalizeError(error);
    }
  }

  /**
   * Normalize an error response from fetch or API post/get call.
   * @param {Response|any} error - The error object thrown.
   * @returns {Promise<{ status: number, data: Object }>}
   */
  async #normalizeError(error) {
    if (error instanceof Response) {
      try {
        const contentType = error.headers.get("Content-Type") || "";
        const data = contentType.includes("application/json")
          ? await error.json()
          : { message: await error.text() };

        return { status: error.status, data };
      } catch {
        return {
          status: error.status,
          data: { message: "Failed to parse error response." },
        };
      }
    }

    // Non-HTTP errors
    return { status: 0, data: { message: String(error) } };
  }

  /**
   * Fetches all programs from the server and refreshes the cache.
   *
   * @async
   * @returns {Promise<void>}
   */
  async fetchPrograms() {
    this.clearPrograms();
    try {
      const response = await this.#api.get(this.#gppProgramsUrl);

      // Fill / refresh the Map.
      const programs = response.matches;

      for (const program of programs) {
        this.#programs.set(program.id, program);
      }
    } catch (error) {
      console.error("Error fetching programs:", error);
    }
  }

  /**
   * Updates on GPP a normal observation for the current target.
   *
   * @async
   * @param {FormData} formData - The form data containing observation details.
   * @returns {Promise<Object>} The normalized response from the API.
   */
  async updateOnGppNormalObservation(formData) {
    // Append the target ID to the form data.
    formData.append("hiddenGoatsTargetIdInput", this.#targetId);
    formData.append("hiddenProgramIdInput", this.#activeProgram.id)
    return await this.#normalizeResponse(() =>
      this.#api.post(this.#gppUpdateNormalObservationUrl, formData, {}, false),
    );
  }

  async saveNormalObservation(formData) {
    // Append the target ID to the form data.
    formData.append("hiddenGoatsTargetIdInput", this.#targetId);
    formData.append("hiddenProgramIdInput", this.#activeProgram.id)
    return await this.#normalizeResponse(() =>
      this.#api.post(this.#gppSaveNormalObservationUrl, formData, {}, false),
    );
  }

  /**
   * Fetch all observations for the given program ID and refresh the cache.
   * @async
   * @param {string} programId  Program identifier (e.g. "GN-2025A-Q-101").
   * @returns {Promise<boolean>} - Whether GPP answered, for the program still picked.
   */
  async fetchObservations(programId) {
    this.clearObservations();

    try {
      const { program, matches } = await this.#api.get(
        `${this.#gppObservationsUrl}?program_id=${programId}`,
      );
      // Another program was picked while these were on their way.
      if (this.#activeProgram && this.#activeProgram.id !== programId) return false;

      this.#programTime = program ?? null;
      // One list holds every observation of the program, ToO ones included. Each
      // carries the program's time, which the science band reads in every form.
      for (const obs of matches?.results ?? []) {
        this.#normalObservations.set(obs.id, { ...obs, program: this.#programTime });
      }
      return true;
    } catch (error) {
      console.error("Error fetching observations:", error);
      return false;
    }
  }

  /** The observing modes GOATS creates ToO observations in. */
  static #tooModes = new Set([
    "GMOS_NORTH_LONG_SLIT",
    "GMOS_SOUTH_LONG_SLIT",
    "GMOS_NORTH_IMAGING",
    "GMOS_SOUTH_IMAGING",
  ]);

  /**
   * Fetch the approved configuration requests of a program and cache those
   * that suit a ToO GOATS can create: approved for a region of the sky, in an
   * observing mode GOATS supports.
   * @async
   * @param {string} programId  Program identifier.
   * @returns {Promise<void>}
   */
  async fetchTooConfigurations(programId) {
    this.#tooConfigurations.clear();

    try {
      const { matches } = await this.#api.get(
        `${this.#gppConfigurationRequestsUrl}?program_id=${encodeURIComponent(programId)}`,
      );
      // Another program was picked while these were on their way.
      if (this.#activeProgram && this.#activeProgram.id !== programId) return;
      for (const configuration of matches ?? []) {
        const mode = configuration?.configuration?.observingMode?.mode;
        if (GPPModel.#targetsRegion(configuration) && GPPModel.#tooModes.has(mode)) {
          this.#tooConfigurations.set(configuration.id, configuration);
        }
      }
    } catch (error) {
      console.error("Error fetching configuration requests:", error);
    }
  }

  /**
   * Whether a configuration was approved for a region of the sky, a range or
   * all of it, rather than for fixed coordinates. A ToO target is unknown
   * until it is triggered, so only a region can cover it.
   * @param {!Object} configurationRequest - Approved configuration request.
   * @returns {boolean}
   * @private
   */
  static #targetsRegion(configurationRequest) {
    const region = configurationRequest?.configuration?.target?.region;
    if (!region) return false;
    // An empty arc covers no sky at all.
    return [region.rightAscensionArc, region.declinationArc].every(
      (arc) => arc?.type === "PARTIAL" || arc?.type === "FULL",
    );
  }

  /**
   * Fetch the values GPP accepts in each form choice. Fetched once: they only
   * change when GPP itself changes.
   * @async
   * @returns {Promise<void>}
   */
  async fetchEnums() {
    try {
      this.#enums = (await this.#api.get(this.#gppEnumsUrl)) ?? {};
    } catch (error) {
      // The form falls back to the choices it ships with.
      console.error("Error fetching GPP enums:", error);
      this.#enums = {};
    }
  }

  /**
   * The form choices GPP defines, labelled for display and keyed by the enum
   * name a field asks for with `optionsFrom`.
   *
   * A value GOATS has no label for in `Lookups[name]` is shown as its own name,
   * so a preset added to GPP is offered rather than silently missing.
   *
   * @returns {!Object<string, !Array<{value: string, labelText: string}>>}
   */
  enumFieldOptions() {
    const options = Object.fromEntries(
      Object.entries(this.#enums).map(([name, values]) => [
        name,
        (values ?? []).map((value) => ({
          value,
          labelText:
            Lookups[name]?.[value] ?? Formatters.titleCaseFromUnderscore(value),
        })),
      ]),
    );

    return {
      ...options,
      tooActivation: this.#capAtTooActivationCeiling(options.tooActivation),
      // The brightness editor takes plain values, not labelled options.
      bands: this.#enums.band,
      units: this.#enums.brightnessUnits,
    };
  }

  /**
   * Disable the ToO activations above the active program's ceiling: GPP flags
   * them and keeps the observation from becoming ready. No ceiling, no limit.
   * @param {!Array<{value: string, labelText: string}>=} options - Least
   *     disruptive first, as GPP lists them.
   * @returns {!Array<Object>|undefined}
   * @private
   */
  #capAtTooActivationCeiling(options) {
    const ceiling = this.#activeProgram?.tooActivationCeiling;
    const max = options?.findIndex((opt) => opt.value === ceiling) ?? -1;
    if (max < 0) return options;
    return options.map((opt, i) => ({ ...opt, disabled: i > max }));
  }

  /**
   * Fetch the configuration options an instrument supports, once per instrument.
   * @async
   * @param {string} instrument  Instrument name, e.g. "GMOS_NORTH".
   * @returns {Promise<{spectroscopy: !Array<Object>, imaging: !Array<Object>}>}
   */
  async fetchConfigOptions(instrument) {
    if (!instrument) return { spectroscopy: [], imaging: [] };
    if (this.#configOptions.has(instrument)) {
      return this.#configOptions.get(instrument);
    }

    try {
      const options = await this.#api.get(
        `${this.#gppConfigOptionsUrl}?instrument=${encodeURIComponent(instrument)}`,
      );
      const value = {
        spectroscopy: options?.spectroscopy ?? [],
        imaging: options?.imaging ?? [],
      };
      this.#configOptions.set(instrument, value);
      return value;
    } catch (error) {
      console.error("Error fetching config options:", error);
      return { spectroscopy: [], imaging: [] };
    }
  }

  /**
   * Build what the observation form is populated with for an approved
   * configuration: the setup the observatory approved, the wavelength it
   * recommends for it, and the choices left open to the user.
   *
   * @param {!Object} configurationRequest - Approved configuration request.
   * @param {{spectroscopy: !Array<Object>, imaging: !Array<Object>}} configOptions
   *     Options the instrument supports.
   * @returns {{observation: !Object, fieldOptions: !Object}} In long slit, the
   *     field options are those of `longSlitFieldOptions`.
   */
  buildConfigurationObservation(configurationRequest, configOptions) {
    const configuration = configurationRequest?.configuration ?? {};
    const mode = configuration.observingMode ?? {};
    const observingMode = { instrument: mode.instrument, mode: mode.mode };
    const fieldOptions = {};

    // Long slit: the configuration fixes the disperser, and the observatory
    // options say which FPUs and filters go with it, and at what wavelength.
    for (const key of ["gmosNorthLongSlit", "gmosSouthLongSlit"]) {
      const grating = mode[key]?.grating;
      if (!grating) continue;

      const options = this.longSlitFieldOptions(key, grating, configOptions);
      // The form opens with no filter, at the wavelength the observatory
      // recommends without one.
      observingMode[key] = {
        grating,
        centralWavelength: {
          nanometers: options.filterWavelengths[""]?.recommended ?? null,
        },
      };
      Object.assign(fieldOptions, options);
      // Left unset on purpose: the slit width is the user's call, and an
      // approved configuration does not fix it. The blank option says so
      // without wording: the field is outlined until it is answered. With no
      // slits from GPP there is nothing to answer, and the list stays empty.
      if (options.fpu.length) {
        fieldOptions.fpu = [{ value: "", labelText: "" }, ...options.fpu];
      }
    }

    // Imaging: the configuration fixes the filters themselves.
    for (const key of ["gmosNorthImaging", "gmosSouthImaging"]) {
      const filters = mode[key]?.filters ?? [];
      if (filters.length) {
        observingMode[key] = { filters: filters.map((filter) => ({ filter })) };
      }
    }

    return {
      observation: {
        instrument: mode.instrument,
        constraintSet: {
          ...(configuration.conditions ?? {}),
          // A configuration approves the conditions, not the elevation range,
          // so the observation starts on the range GPP itself defaults to.
          elevationRange: { airMass: { min: 1.0, max: 2.0 } },
        },
        // Likewise for the position angle: unbounded, as GPP starts every
        // observation but MOS (lucuma-odb, `defaultPosAngleConstraintMode`).
        posAngleConstraint: { mode: "UNBOUNDED", angle: { degrees: 0 } },
        // What GPP gives a new observation, rather than the first option.
        priority: "MEDIUM",
        schedulingConstraints: {
          // Except the activation: the most the program may declare.
          tooActivation: this.#activeProgram?.tooActivationCeiling ?? "NONE",
          schedulingMode: "UNCONSTRAINED",
        },
        // An approved configuration is ready to be observed, so the new
        // observation starts defined rather than undefined.
        workflow: { value: { state: "DEFINED" } },
        targetEnvironment: {
          firstScienceTarget: {
            // Black body is the only SED GOATS builds, so it is the one the
            // form opens on, at the temperature its editor suggests.
            sourceProfile: {
              point: { bandNormalized: { sed: { blackBodyTempK: {} } } },
            },
          },
        },
        observingMode,
        program: this.#programTime,
      },
      fieldOptions,
    };
  }

  /**
   * What a GMOS long slit observation with a grating can be given, as the
   * observatory offers it: the FPUs and filters that go with the grating in long
   * slit, what each filter passes and the wavelength recommended with it, the
   * resolution of each slit, and the λ dithers GPP takes by default.
   *
   * @param {string} key - "gmosNorthLongSlit" or "gmosSouthLongSlit".
   * @param {string} grating
   * @param {{spectroscopy: !Array<Object>}} configOptions - Options the
   *     instrument supports.
   * @returns {!Object} Field options for `fpu` and `filter`, with
   *     `filterWavelengths` by filter ("" for none), `fpuResolutions` by FPU and
   *     `defaultWavelengthDithers`.
   */
  longSlitFieldOptions(key, grating, configOptions) {
    // An option carries the arm it belongs to, and only one of the two.
    const arm = (option) => option.gmosNorth ?? option.gmosSouth;
    // The observatory offers the grating for IFU, MOS and nod and shuffle
    // too, with FPUs GPP refuses in long slit and filters of their own.
    const matching = (configOptions?.spectroscopy ?? []).filter(
      (o) => arm(o)?.grating === grating && arm(o).fpu?.startsWith("LONG_SLIT_"),
    );
    // What each filter passes, the same through every slit, and the central
    // wavelength the observatory recommends with it, when the filter passes it.
    const filterWavelengths = {};
    for (const o of matching) {
      const [min, max, optimal] = [
        o.wavelengthMin,
        o.wavelengthMax,
        o.wavelengthOptimal,
      ].map((wavelength) => Number(wavelength.nanometers));
      filterWavelengths[arm(o).filter ?? ""] = {
        min,
        max,
        recommended: optimal >= min && optimal <= max ? optimal : null,
      };
    }
    // Named as GOATS names the FPUs elsewhere, the mode included, as other
    // modes will offer FPUs of their own.
    const fpuNames =
      key === "gmosNorthLongSlit"
        ? Lookups.gmosNorthBuiltinFpu
        : Lookups.gmosSouthBuiltinFpu;
    const filters = GPPModel.#uniqueOptions(
      matching.map((o) => ({
        value: arm(o).filter,
        labelText: o.filterLabel,
      })),
    );
    // No filter is one of GPP's choices, and the only one with the B1200. Listed,
    // the form falls back to every filter only when GPP gave none, as for the FPUs.
    const noFilter = matching.some((o) => !arm(o).filter);
    const options = {
      fpu: GPPModel.#uniqueOptions(
        matching.map((o) => ({
          value: arm(o).fpu,
          labelText: fpuNames[arm(o).fpu] ?? o.fpuLabel,
        })),
      ),
      filter: noFilter ? [{ value: "", labelText: "None" }, ...filters] : filters,
      filterWavelengths,
      // The resolution each slit gives with the grating, as GPP rates it.
      fpuResolutions: Object.fromEntries(
        matching
          .filter((o) => o.resolution != null)
          .map((o) => [arm(o).fpu, o.resolution]),
      ),
    };
    // What GPP dithers by when none is given, which depends on the grating alone.
    const dither = Lookups.gmosDefaultWavelengthDither[grating.split("_")[0]];
    if (dither != null) options.defaultWavelengthDithers = [0, dither, -dither];
    return options;
  }

  /**
   * Drop the options without a value and the repeated ones, keeping order.
   * @param {!Array<{value: ?string, labelText: ?string}>} options
   * @returns {!Array<{value: string, labelText: string}>}
   * @private
   */
  static #uniqueOptions(options) {
    const seen = new Map();
    for (const { value, labelText } of options) {
      if (value && !seen.has(value)) seen.set(value, labelText ?? value);
    }
    return Array.from(seen, ([value, labelText]) => ({ value, labelText }));
  }

  /**
   * Get an approved configuration request that is already in the cache.
   * @param {string} configurationId
   * @returns {Object|undefined}
   */
  getTooConfiguration(configurationId) {
    return this.#tooConfigurations.get(configurationId);
  }

  /**
   * All cached approved configuration requests as an array.
   * @type {!Array<!Object>}
   */
  get tooConfigurationsList() {
    return Array.from(this.#tooConfigurations.values());
  }

  /**
   * The targets of each cached ToO configuration, keyed by its ID: the distinct
   * names of the science targets of the observations it applies to. As Explore,
   * it reads the link from each observation's configuration requests: the
   * request's own applicable observations leave out those whose target is a
   * region, the ToO ones. Calibrations are left out, as Explore leaves them: GPP
   * adds them with the same configuration, on standard stars.
   * @type {!Map<string, !Array<string>>}
   */
  get tooConfigurationTargets() {
    const targets = new Map(this.tooConfigurationsList.map((c) => [c.id, new Set()]));
    for (const observation of this.#normalObservations.values()) {
      if (observation.calibrationRole) continue;
      for (const { id } of observation.configurationRequests ?? []) {
        for (const target of observation.targetEnvironment?.asterism ?? []) {
          targets.get(id)?.add(target.name);
        }
      }
    }
    return new Map([...targets].map(([id, names]) => [id, [...names]]));
  }

  get normalObservationsCount() {
    return this.#normalObservations.size;
  }

  /**
   * Get a program object that is already in the cache. Also sets the active
   * program to track the last retrieved.
   * @param {string} programId
   * @returns {Object|undefined}
   */
  getProgram(programId) {
    const program = this.#programs.get(programId);
    this.#activeProgram = program || null;
    return program;
  }

  /**
   * Get a normal observation object that is already in the cache. Also sets the active
   * observation to track the last retrieved.
   * @param {string} observationId
   * @returns {Object|undefined}
   */
  getNormalObservation(observationId) {
    const obs = this.#normalObservations.get(observationId);
    this.#activeObservation = obs || null;
    return obs;
  }

  /**
   * The last retrieved observation from cache.
   * @returns {Object|null}
   */
  get activeObservation() {
    return this.#activeObservation;
  }

  /**
   * The last retrieved program from cache.
   * @returns {Object|null}
   */
  get activeProgram() {
    return this.#activeProgram;
  }

  /**
   * All cached normal observations as an array.
   * @type {!Array<!Object>}
   */
  get normalObservationsList() {
    return Array.from(this.#normalObservations.values());
  }

  /**
   * All cached normal observation IDs.
   * @type {!Array<string>}
   */
  get normalObservationsIds() {
    return Array.from(this.#normalObservations.keys());
  }

  /**
   * All cached programs as an array.
   * @returns {!Array<!Object>}
   */
  get programsList() {
    return Array.from(this.#programs.values());
  }

  /**
   * All cached program IDs.
   * @returns {!Array<string>}
   */
  get programsIds() {
    return Array.from(this.#programs.keys());
  }
}

/**
 * View layer: owns the DOM subtree for the GPP widget and exposes
 * methods the controller can call (`render`, `bindCallback`).
 *
 * @class
 */
class GPPView {
  #options;
  #template;
  #container;
  #parentElement;
  #form = null;
  #formContainer;
  #poPanel; // ProgramObservationsPanel instance.
  #callbacks = {};

  /** States of an observation that is being or was executed. */
  static #LOCKED_STATES = ["ONGOING", "SUSPENDED", "COMPLETED"];

  /**
   * Construct the view, inject the template, and attach it to the DOM.
   * @param {GPPTemplate} template
   * @param {HTMLElement} parentElement
   * @param {Object} options
   */
  constructor(template, parentElement, options) {
    this.#template = template;
    this.#parentElement = parentElement;
    this.#options = options;

    this.#container = this.#create();
    this.#formContainer = this.#container.querySelector(
      `#observationFormContainer`,
    );
    this.#parentElement.appendChild(this.#container);

    this.#poPanel = new ProgramObservationsPanel(
      this.#container.querySelector(`#programObservationsPanelContainer`),
      { debug: false },
    );

    // Bind the renders and callbacks.
    this.render = this.render.bind(this);
    this.bindCallback = this.bindCallback.bind(this);
  }

  /**
   * Creates the initial DOM by delegating to the template.
   * @return {!HTMLElement}
   * @private
   */
  #create() {
    return this.#template.create();
  }

  /**
   * Whether an observation is being or was executed, so that it cannot be edited.
   * @param {Object} observation
   * @returns {boolean}
   */
  static isLocked(observation) {
    return GPPView.#LOCKED_STATES.includes(observation?.workflow?.value?.state);
  }

  /**
   * Update the observation form with a normal observation.
   * @param {Object} observation
   * @private
   */
  #updateNormalObservation(observation, fieldOptions) {
    const isCalibration = Boolean(observation?.calibrationRole);
    const isLocked = GPPView.isLocked(observation);
    // GOATS cannot save a mode it has no fields for; the form says why.
    const isUnsupported = Boolean(ObservationForm.unsupportedMode(observation));
    this.#poPanel.toggleUpdateButton(isLocked || isUnsupported);
    this.#form = new ObservationForm(this.#formContainer, {
      observation: observation,
      mode: "normal",
      readOnly: isCalibration || isLocked || isUnsupported,
      allowStateEdit: isCalibration && !isLocked,
      target: this.#targetInfo(),
      fieldOptions,
      callbacks: this.#buildObservationFormCallbacks(),
    });
  }

  /**
   * Update the observation form with an approved ToO configuration.
   * @param {Object} observation - Observation shaped data for the form.
   * @param {Object} fieldOptions - Choices left open by the configuration.
   * @returns {boolean} Whether it can be created: GPP gave every field's choices.
   * @private
   */
  #updateTooConfiguration(observation, fieldOptions) {
    this.#form = new ObservationForm(this.#formContainer, {
      observation: observation,
      mode: "too",
      readOnly: false,
      target: this.#targetInfo(),
      fieldOptions,
      callbacks: this.#buildObservationFormCallbacks(),
    });
    return this.#form.missingChoices.length === 0;
  }

  /**
   * Build the target info (name and coordinates) exposed to the form so locked
   * override fields can display the real target value.
   * @returns {{name: string, ra: string, dec: string}}
   * @private
   */
  #targetInfo() {
    return {
      name: this.#options.targetName,
      ra: this.#options.targetRa,
      dec: this.#options.targetDec,
    };
  }

  /**
   * Show that the form is being put together, since the configuration options
   * are fetched from GPP before it can be rendered.
   * @param {string} [message] - What is loading.
   * @private
   */
  #showObservationFormLoading(message = "Loading the approved configuration...") {
    this.#form = null;
    this.#formContainer.innerHTML = `
      <div class="d-flex justify-content-center align-items-center gap-2 py-5 my-3 text-body-secondary">
        <div class="spinner-border" role="status">
          <span class="visually-hidden">Loading...</span>
        </div>
        <span class="fst-italic">${message}</span>
      </div>
    `;
  }

  /**
   * Clear the current observation form.
   * @private
   */
  #clearObservationForm() {
    this.#formContainer.innerHTML = "";
    this.#form = null;
  }

  #showCreateNewObservation() {
    this.#form = new ObservationForm(this.#formContainer, {
      observation: observation,
      mode: "too",
      readOnly: false,
      callbacks: this.#buildObservationFormCallbacks(),
    });
  }

  #buildObservationFormCallbacks() {
    return {
      onFinderChartDownload: async (payload) => {
        return await this.#callbacks.finderChartDownload?.(payload);
      },
      onProgramFinderCharts: async () => {
        return await this.#callbacks.programFinderCharts?.();
      },
      onConfirmOverwrite: async (payload) => {
        return await this.#callbacks.confirmOverwrite?.(payload);
      },
      onConfirmRemoval: async (payload) => {
        return await this.#callbacks.confirmRemoval?.(payload);
      },
    };
  }

  /**
   * Get the data from the observation form.
   * @return {Object|null} The form data, or null if no form is present.
   * @private
   */
  #getFormData() {
    if (this.#form) {
      const formData = this.#form.getData();
      return formData;
    }
    return null;
  }

  /**
   * Render hook called by the controller.
   * @param {String} viewCmd  Command string.
   * @param {Object} parameter  Payload of parameters.
   */
  render(viewCmd, parameter) {
    switch (viewCmd) {
      // Program renders.
      case "updatePrograms":
        this.#poPanel.updatePrograms(parameter.programs);
        break;
      case "programsLoading":
        this.#poPanel.toggleProgramsLoading(true);
        break;
      case "programsLoaded":
        this.#poPanel.toggleProgramsLoading(false);
        break;

      // Normal observation renders.
      case "updateNormalObservations":
        this.#poPanel.updateNormalObservations(parameter.observations);
        break;
      case "resetNormalObservations":
        this.#poPanel.clearNormalSelect();
        if (!parameter?.keepForm) this.#clearObservationForm();
        break;
      case "normalObservationsLoading":
        this.#poPanel.toggleNormalLoading(true);
        break;
      case "normalObservationsLoaded":
        this.#poPanel.toggleNormalLoading(false);
        break;
      case "updateNormalObservation":
        this.#updateNormalObservation(parameter.observation, parameter.fieldOptions);
        break;

      // ToO observation renders.
      case "updateTooConfigurations":
        this.#poPanel.updateTooConfigurations(
          parameter.configurations,
          parameter.targets,
        );
        break;
      case "showCreateNewObservation":
        this.#showCreateNewObservation();
        break;
      case "resetTooObservations":
        this.#poPanel.clearTooSelect();
        if (!parameter?.keepForm) this.#clearObservationForm();
        break;
      case "tooObservationsLoading":
        this.#poPanel.toggleTooLoading(true);
        break;
      case "tooObservationsLoaded":
        this.#poPanel.toggleTooLoading(false);
        break;
      case "updateTooConfiguration":
        return this.#updateTooConfiguration(parameter.observation, parameter.fieldOptions);

      // Observation helpers.
      case "getSelection":
        return this.#poPanel.selection;
      case "restoreSelection":
        this.#poPanel.restoreSelection(parameter);
        break;
      case "disableObservationButtons":
        this.#poPanel.toggleAllButtons(true);
        break;
      case "enableObservationButtons":
        this.#poPanel.toggleAllButtons(false);
        break;
      case "disableTooButtons":
        this.#poPanel.toggleTooButtons(true);
        break;
      case "enableTooButtons":
        this.#poPanel.toggleTooButtons(false);
        break;

      // Form renders.
      case "clearObservationForm":
        this.#clearObservationForm();
        break;
      case "observationFormLoading":
        this.#showObservationFormLoading(parameter);
        break;
      case "getFormData":
        return this.#getFormData();

      case "checkRequired":
        return this.#form?.checkRequired() ?? [];

      default:
        console.warn(`[GPPView] Unknown render command: ${viewCmd}`);
        break;
    }
  }

  /**
   * Register controller callbacks for DOM events.
   * @param {String} event
   * @param {function()} handler
   */
  bindCallback(event, handler) {
    const selector = `[data-action="${event}"]`;
    switch (event) {
      case "selectProgram":
        this.#poPanel.onProgramSelect((id) => handler({ programId: id }));
        break;
      case "selectNormalObservation":
        this.#poPanel.onNormalSelect((id) => handler({ observationId: id }));
        break;
      case "selectTooConfiguration":
        this.#poPanel.onTooSelect((id) => handler({ configurationId: id }));
        break;
      case "updateObservation":
        this.#poPanel.onUpdate(handler);
        break;
      case "saveObservation":
        this.#poPanel.onSave(handler);
        break;
      case "createAndSaveTooObservation":
        this.#poPanel.onCreateNew(handler);
        break;
      case "finderChartDownload":
        this.#callbacks.finderChartDownload = handler;
        break;
      case "programFinderCharts":
        this.#callbacks.programFinderCharts = handler;
        break;
      case "confirmOverwrite":
        this.#callbacks.confirmOverwrite = handler;
        break;
      case "confirmRemoval":
        this.#callbacks.confirmRemoval = handler;
        break;
    }
  }
}

/**
 * Controller layer: mediates between model and view.
 * @class
 */
class GPPController {
  #options;
  #model;
  #view;
  /** The observation or ToO configuration last picked, whose form is on its way. */
  #formFor = null;
  #modal;
  #toast;

  /**
   * Hook up model ↔ view wiring and register event callbacks.
   * @param {GPPModel} model
   * @param {GPPView}  view
   * @param {Object}   options
   */
  constructor(model, view, options) {
    this.#model = model;
    this.#view = view;
    this.#options = options;
    this.#toast = options.toast;
    this.#modal = options.modal;

    // Bind the callbacks.
    // Program callbacks.
    this.#view.bindCallback("selectProgram", (item) =>
      this.#selectProgram(item.programId),
    );

    // Normal observation callbacks.
    this.#view.bindCallback("selectNormalObservation", (item) => {
      this.#selectNormalObservation(item.observationId);
    });
    this.#view.bindCallback("updateObservation", () => {
      this.#updateOnGppNormalObservation();
    });
    this.#view.bindCallback("saveObservation", () => this.#saveObservation());

    // ToO observation callbacks.
    this.#view.bindCallback("selectTooConfiguration", (item) => {
      this.#selectTooConfiguration(item.configurationId);
    });
    this.#view.bindCallback("createAndSaveTooObservation", () =>
      this.#createAndSaveTooObservation(),
    );
    //findercharts callbacks.
    this.#view.bindCallback("finderChartDownload", (payload) =>
      this.#downloadFinderChart(payload),
    );
    this.#view.bindCallback("programFinderCharts", () =>
      this.#getProgramFinderCharts(),
    );
    this.#view.bindCallback("confirmOverwrite", (payload) =>
      this.#confirmFinderChartOverwrite(payload),
    );
    this.#view.bindCallback("confirmRemoval", (payload) =>
      this.#confirmFinderChartRemoval(payload),
    );
  }

  /**
   * Format a byte count for display.
   * @param {number|string|null} bytes Size in bytes.
   * @returns {string} Human readable size.
   * @private
   */
  #formatBytes(bytes) {
    const value = Number(bytes);
    if (!Number.isFinite(value)) return "unknown size";
    if (value < 1024) return `${value} B`;
    if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`;
    return `${(value / (1024 * 1024)).toFixed(1)} MB`;
  }

  /**
   * Ask how a shared finder chart should be removed.
   * @param {{item: Object, others: number, uncertain: boolean}} payload Chart and usage.
   * @returns {Promise<"delete"|"unassign"|null>} Chosen removal, or null if dismissed.
   * @private
   */
  #confirmFinderChartRemoval({ item, others, uncertain }) {
    const name = Utils.escapeHTML(String(item.fileName ?? "This finder chart"));
    const usage = uncertain
      ? `<strong>${name}</strong> may be used by other observations in this
         program; the list of observations was too long to check completely.`
      : `<strong>${name}</strong> is also used by ${others} other
         observation${others === 1 ? "" : "s"} in this program.`;

    this.#modal.show({
      title: "Finder chart is shared",
      body: `
        <p class="mb-2">${usage}</p>
        <p class="mb-0">
          Remove it from this observation only, or delete it from the program for
          all of them?
        </p>
      `,
      footer: `
        <button type="button" class="btn btn-secondary" id="fc-unassign">
          Remove from observation
        </button>
        <button type="button" class="btn btn-danger" id="fc-delete">
          Delete from program
        </button>
      `,
      dialogClasses: ["modal-dialog-centered"],
    });

    const element = document.getElementById("modalManager");

    return new Promise((resolve) => {
      let answer = null;
      element.querySelector("#fc-unassign").addEventListener("click", () => {
        answer = "unassign";
        this.#modal.hide();
      });
      element.querySelector("#fc-delete").addEventListener("click", () => {
        answer = "delete";
        this.#modal.hide();
      });
      element.addEventListener("hidden.bs.modal", () => resolve(answer), {
        once: true,
      });
    });
  }

  async #getProgramFinderCharts() {
    const programId = this.#model.activeProgram?.id;
    if (!programId) return { results: [], hasMore: false };
    const { status, data } =
      await this.#model.getProgramFinderCharts(programId);
    if (status < 200 || status >= 300) {
      throw new Error(data?.detail || "Finder chart list request failed.");
    }
    return { results: data?.results ?? [], hasMore: Boolean(data?.hasMore) };
  }

  /**
   * Ask the user how to handle a stored finder chart with the same name.
   * @param {{file: File, existing: Object, sameSize: boolean}} payload Selected
   * file, stored chart, and whether their sizes match.
   * @returns {Promise<"overwrite"|"existing"|null>} Choice, or null if dismissed.
   * @private
   */
  #confirmFinderChartOverwrite({ file, existing, sameSize }) {
    const name = Utils.escapeHTML(String(existing.fileName));
    const detail = sameSize
      ? `<strong>${name}</strong> is already stored in this program with the same
         size, so it looks like the same file.`
      : `<strong>${name}</strong> is already stored in this program, but with a
         different size (${this.#formatBytes(existing.fileSize)} stored,
         ${this.#formatBytes(file.size)} selected).`;
    const question = sameSize
      ? "Overwrite the stored file, or keep the one already in the program?"
      : `Overwrite the stored file, or keep it and just attach it to this
         observation?`;

    this.#modal.show({
      title: "Finder chart already in program",
      body: `
        <p class="mb-2">${detail}</p>
        <p class="mb-0">${question}</p>
      `,
      footer: `
        <button type="button" class="btn btn-secondary" id="fc-keep">
          ${sameSize ? "Keep current" : "Use existing"}
        </button>
        <button type="button" class="btn btn-danger" id="fc-overwrite">
          Overwrite
        </button>
      `,
      dialogClasses: ["modal-dialog-centered"],
    });

    const element = document.getElementById("modalManager");

    return new Promise((resolve) => {
      let answer = null;
      element.querySelector("#fc-keep").addEventListener("click", () => {
        answer = "existing";
        this.#modal.hide();
      });
      element.querySelector("#fc-overwrite").addEventListener("click", () => {
        answer = "overwrite";
        this.#modal.hide();
      });
      element.addEventListener("hidden.bs.modal", () => resolve(answer), {
        once: true,
      });
    });
  }

  async #downloadFinderChart({ attachmentId }) {
    if (!attachmentId) throw new Error("Missing attachment id.");
    const { status, data } =
      await this.#model.getFinderChartDownloadUrl(attachmentId);
    if (status < 200 || status >= 300) {
      throw new Error(data?.detail || "Download URL request failed.");
    }
    const url = data?.url;
    if (!url) throw new Error("Missing download URL.");
    return { url };
  }

  /**
   * Updates a normal observation in GPP.
   * Shows progress and result modals, and refreshes the observations list.
   * @returns {Promise<void>}
   * @private
   */
  async #updateOnGppNormalObservation() {
    const formData = this.#view.render("getFormData");

    if (formData == null) {
      this.#showMissingFormModal(
        "Missing Form Data",
        "No form data available to update on GPP and save an observation.",
      );
      // Don't refresh observations or disable buttons, just return.
      return;
    }
    if (this.#missingRequired("update")) return;

    const { ACTIONS } = GPPController;
    // Of a calibration, only the state is updated.
    const action = formData.has("isCalibration") ? ACTIONS.calibration : ACTIONS.update;
    const finish = this.#startProgress(action, formData);

    // Attempt to update the normal observation.
    const { status, data } =
      await this.#model.updateOnGppNormalObservation(formData);

    finish(status, data);
    await this.#reloadObservations(data);
  }

  /**
   * Show the observations as they are in GPP once a request ended. One that did not
   * go through keeps the form as the user filled it in, to be fixed and sent again.
   * @param {?Object} data - The response data.
   * @returns {Promise<void>}
   * @private
   */
  async #reloadObservations(data) {
    const wentThrough = data?.status === "Success" || data?.status === "Partial Success";
    await this.#resetAndUpdateObservations(this.#model.activeProgram.id, {
      keepForm: !wentThrough,
    });
  }

  /**
   * Creates and saves a new ToO observation.
   * Uses ModalManager to show progress and results.
   * @returns {Promise<void>} A promise that resolves when the operation is complete.
   * @private
   */
  async #createAndSaveTooObservation() {
    const formData = this.#view.render("getFormData");

    if (formData == null) {
      this.#showMissingFormModal(
        "Missing Form Data",
        "No form data available to create a new observation.",
      );
      // Don't refresh observations or disable buttons, just return.
      return;
    }
    if (this.#missingRequired("create")) return;

    const finish = this.#startProgress(GPPController.ACTIONS.create, formData);

    // Attempt to create the ToO observation.
    const { status, data } = await this.#model.createTooObservation(formData);

    finish(status, data);
    await this.#reloadObservations(data);
  }

  /**
   * Whether the form leaves something GPP needs empty, which it then says. The
   * form outlines those fields and brings the first into view.
   * @param {string} verb - What the user asked for: "update" or "create".
   * @returns {boolean}
   * @private
   */
  #missingRequired(verb) {
    const missing = this.#view.render("checkRequired") ?? [];
    if (!missing.length) return false;
    const fields = missing.length === 1 ? "field" : "fields";
    this.#showMissingFormModal(
      "Missing required fields",
      `Fill in the following ${fields}, then ${verb} the observation again:`,
      missing,
    );
    return true;
  }

  /**
   * Shows a modal indicating that the observation form is missing or incomplete, in
   * the look of a request's result.
   * @param {string} title - The title to display in the modal.
   * @param {string} lead - What is wrong or what to do.
   * @param {!Array<string>} [fields] - The fields to fill in, when known.
   * @returns {void}
   * @private
   */
  #showMissingFormModal(title, lead, fields = []) {
    const escape = Utils.escapeHTML;
    const list = fields.length
      ? `<ul class="gpp-result-reasons mb-0">${fields.map((field) => `<li>${escape(field)}</li>`).join("")}</ul>`
      : '<p class="gpp-why-note">Please fill out the observation form before submitting.</p>';
    // The title's icon is the warning: no card, as there are no steps to set it apart from.
    this.#modal.show({
      title: GPPController.#renderTitle("warning", title),
      body: `
        <div class="gpp-result gpp-result-warning" role="alert">
          <p class="mb-0">${escape(lead)}</p>
          ${list}
        </div>`,
      backdrop: "static",
      dialogClasses: ["modal-dialog-centered", "modal-lg", "gpp-result-dialog"],
    });
  }

  /**
   * What each request does: its title while it runs, and its steps, in order, with
   * what to say of each while it runs. The steps in `goesOn` do not stop the request
   * when they fail.
   * @type {!Object<string, {title: string, steps: !Object<string, string>,
   *     goesOn: (!Array<string>|undefined)}>}
   */
  static ACTIONS = {
    update: {
      title: "Updating observation",
      steps: {
        "GPP login": "Checking",
        Form: "Checking",
        Target: "Updating",
        Observation: "Updating",
        State: "Recalculating",
      },
      goesOn: ["Target"],
    },
    calibration: {
      title: "Updating observation",
      steps: { "GPP login": "Checking", Form: "Checking", State: "Recalculating" },
    },
    create: {
      title: "Creating observation",
      steps: {
        "GPP login": "Checking",
        Form: "Checking",
        Target: "Creating",
        Observation: "Creating",
        State: "Recalculating",
        GOATS: "Saving",
      },
      goesOn: ["State"],
    },
    save: {
      title: "Saving observation in GOATS",
      steps: { Form: "Checking", GOATS: "Saving" },
    },
  };

  /**
   * The step each stage of the server belongs to.
   * @type {!Object<string, string>}
   * @private
   */
  static #STEP_OF = {
    "Credentials Check": "GPP login",
    "Data Normalization": "Form",
    "Data Validation": "Form",
    "Create Sidereal Target": "Target",
    "Update Sidereal Target": "Target",
    "Create Observation": "Observation",
    "Update Observation": "Observation",
    "Update Workflow State": "State",
    "Save Observation in GOATS": "GOATS",
  };

  /**
   * How a step is drawn and said, by its state.
   * @type {!Object<string, {icon: string, said: string}>}
   * @private
   */
  static #STEP_STATES = {
    done: { icon: "fa-circle-check", said: "done" },
    error: { icon: "fa-circle-xmark", said: "failed" },
    warning: { icon: "fa-circle-exclamation", said: "needs attention" },
    running: { icon: "fa-circle-notch fa-spin", said: "running" },
    none: { icon: "fa-circle", said: "not reached" },
  };

  /**
   * The steps of a request, with what happened to each.
   * @param {!Object} action - The request, one of `ACTIONS`.
   * @param {!Array<{stage: string, status: string, message: string,
   *     label: (string|undefined),
   *     details: (!Array<{severity: string, text: string}>|undefined)}>} messages - The
   *     stages that ended.
   * @returns {!Array<{name: string, state: string, text: string,
   *     why: ?{message: string, details: !Array<!Object>}}>} - Each step with what to
   *     say in it and, when it takes more than that, why.
   * @private
   */
  static #stepsOf(action, messages) {
    return Object.keys(action.steps).map((name) => {
      const own = messages.filter(({ stage }) => GPPController.#STEP_OF[stage] === name);
      const shown = own.find(({ status }) => status === "Error") ?? own.at(-1);
      // One that was skipped was not reached.
      const state =
        { Success: "done", Error: "error", Warning: "warning" }[shown?.status] ?? "none";
      if (state === "none") return { name, state, text: "", why: null };
      const { label = "", message, details = [] } = shown;
      const why = label || details.length > 0 ? { message, details } : null;
      return { name, state, text: label || message, why };
    });
  }

  /**
   * The modal while a request runs: every step that ended with what happened, and the
   * one that runs with what it is doing.
   *
   * @param {!Object} action - The request, one of `ACTIONS`.
   * @param {!Array<!Object>} ended - The stages that ended, see `#stepsOf`.
   * @param {?string} [id=null] - ID of the observation, when it exists beforehand.
   * @returns {{title: string, body: string, footer: string}} - HTML for the modal.
   */
  renderRunning(action, ended, id = null) {
    const steps = GPPController.#stepsOf(action, ended);
    const last = steps.findLastIndex(({ state }) => state !== "none");
    const stopped =
      steps[last]?.state === "error" && !action.goesOn?.includes(steps[last].name);
    const next = stopped ? null : steps[last + 1];
    if (next) {
      next.state = "running";
      const doing = action.steps[next.name];
      next.text = next.name === "Observation" && id ? `${doing} ${id}` : doing;
    }
    const latest = ended.length > 0 ? GPPController.#STEP_OF[ended.at(-1).stage] : null;
    // Closing or reloading the page loses the result, not the request.
    const note = "Don't close or reload this page until it finishes.";
    return {
      title: GPPController.#renderTitle("running", action.title),
      body: `
        <div class="gpp-result" role="status" aria-live="polite">
          ${GPPController.#renderSteps(steps, { latest })}
        </div>`,
      footer: `
        <p class="gpp-result-note">
          <i class="fa-solid fa-circle-info" aria-hidden="true"></i>
          <span>${next?.name === "State" ? "GPP can take up to a minute. " : ""}${note}</span>
        </p>`,
    };
  }

  /**
   * The modal once a request ended: what happened as its title, every step with what
   * happened to it, and why for those that need attention.
   *
   * @param {!Object} action - The request, one of `ACTIONS`.
   * @param {!Object} data - The response, with `status`, `summary` and `messages`.
   * @returns {{title: string, body: string}} - HTML for the modal.
   */
  renderResult(action, data) {
    const tone = data.messages.every(({ status }) => status === "Success")
      ? "success"
      : data.status === "Failure"
        ? "danger"
        : "warning";
    const steps = GPPController.#stepsOf(action, data.messages);
    return {
      title: GPPController.#renderTitle(tone, data.summary ?? data.status),
      body: `
        <div class="gpp-result gpp-result-${tone}" role="${tone === "success" ? "status" : "alert"}">
          ${GPPController.#renderSteps(steps, { tone })}
          ${GPPController.#renderWhy(steps)}
        </div>`,
    };
  }

  /**
   * The steps of a request, in a row.
   * @param {!Array<!Object>} steps - The steps, see `#stepsOf`.
   * @param {{tone: (string|undefined), latest: ?string}} [options] - `tone` of the
   *     outcome, which a step that failed takes: "danger" or "warning"; `latest`, the
   *     step that just ended.
   * @returns {string} - HTML.
   * @private
   */
  static #renderSteps(steps, { tone = "danger", latest = null } = {}) {
    const items = steps.map(({ name, state, text, why }) => {
      // In a request that went through in part, what failed is not an error.
      const drawn = state === "error" && tone === "warning" ? "warning" : state;
      const { icon, said } = GPPController.#STEP_STATES[drawn];
      const classes = ["gpp-step", `gpp-step-${state}`];
      if (name === latest) classes.push("gpp-step-latest");
      if (name === "State") classes.push("gpp-step-outcome");
      if (why) classes.push("gpp-step-explained");
      return `
        <li class="${classes.join(" ")}">
          <span class="gpp-step-dot"><i class="fa-solid ${icon}" aria-hidden="true"></i></span>
          <span class="gpp-step-name">${name}<span class="visually-hidden">: ${said}</span></span>
          <span class="gpp-step-text">${GPPController.#withIds(text)}</span>
        </li>`;
    });
    return `<ol class="gpp-steps" aria-label="Steps">${items.join("")}</ol>`;
  }

  /**
   * Why the steps that need attention do, under all of them.
   * @param {!Array<!Object>} steps - The steps, see `#stepsOf`.
   * @returns {string} - HTML, empty when none does.
   * @private
   */
  static #renderWhy(steps) {
    const withIds = GPPController.#withIds;
    const failed = steps.filter(({ why }) => why);
    const sameReasons = (a, b) =>
      a.details.length > 0 && JSON.stringify(a.details) === JSON.stringify(b.details);
    const explained = failed
      // Two steps that failed for the same reasons are explained once, at the last one,
      // naming what each is about.
      .filter(
        ({ why }, index, all) => !all.slice(index + 1).some((later) => sameReasons(why, later.why)),
      )
      .map((step) => {
        const shared = failed.filter(({ why }) => sameReasons(step.why, why));
        if (shared.length < 2) return step;
        const message = GPPController.#joinIds(shared.map(({ why }) => why.message));
        return { ...step, why: { ...step.why, message } };
      });
    const items = explained.map(({ name, why: { message, details } }) => {
      const notes = details.filter(({ severity }) => severity === "note");
      const reasons = details.filter(({ severity }) => severity !== "note");
      const end = reasons.length > 0 ? ":" : /\w$/.test(message) ? "." : "";
      const said = withIds(`${message}${end}`);
      const lead = name === "State" ? said.replace(GPPController.#STATES, "<b>$&</b>") : said;
      const list = reasons.map(({ severity, text }) =>
        severity === "warning"
          ? `<li><span class="gpp-result-tag">Warning</span> ${withIds(text)}</li>`
          : `<li>${withIds(text)}</li>`,
      );
      return `
        <div class="gpp-why">
          <p class="gpp-why-lead">${lead}</p>
          ${notes.map(({ text }) => `<p class="gpp-why-note">${withIds(text)}</p>`).join("")}
          ${list.length > 0 ? `<ul class="gpp-result-reasons">${list.join("")}</ul>` : ""}
        </div>`;
    });
    return items.length > 0 ? `<div class="gpp-result-why">${items.join("")}</div>` : "";
  }

  /**
   * The states of an observation, as the server names them.
   * @type {!RegExp}
   * @private
   */
  static #STATES = new RegExp(
    `\\b(?:${Object.values(Lookups.workflowState).join("|")})\\b`,
    "g",
  );

  /**
   * The IDs of observations and targets, e.g. "o-4f2" or "t-2b9".
   * @type {!RegExp}
   * @private
   */
  static #ID = /\b[ot]-[1-9a-f][0-9a-f]*\b/g;

  /**
   * Escape a text and set apart the IDs of observations and targets in it.
   * @param {*} text
   * @returns {string} - HTML.
   * @private
   */
  static #withIds(text) {
    return Utils.escapeHTML(String(text ?? "")).replace(
      GPPController.#ID,
      '<span class="gpp-result-id">$&</span>',
    );
  }

  /**
   * One message for several that say the same of different IDs, e.g. "Your GPP
   * account cannot edit t-2b9 or o-4f2"; the last one when they say different things.
   * @param {!Array<string>} messages - In the order of their steps.
   * @returns {string}
   * @private
   */
  static #joinIds(messages) {
    const ids = messages.map((message) => message.match(GPPController.#ID) ?? []);
    const said = new Set(messages.map((message) => message.replace(GPPController.#ID, "#")));
    if (said.size > 1 || ids.some((found) => found.length !== 1)) return messages.at(-1);
    return [...said][0].replace("#", [...new Set(ids.flat())].join(" or "));
  }

  /**
   * The title of the modal: an icon in the tone of the outcome, and a text.
   * @param {string} tone - "running", "success", "warning" or "danger".
   * @param {string} text - What is being done or what happened.
   * @returns {string} - HTML.
   * @private
   */
  static #renderTitle(tone, text) {
    const icon = {
      running: "fa-circle-notch fa-spin",
      success: "fa-circle-check",
      warning: "fa-circle-exclamation",
      danger: "fa-circle-xmark",
    }[tone];
    return `
      <span class="gpp-result-title gpp-result-${tone}">
        <i class="fa-solid ${icon} gpp-result-icon" aria-hidden="true"></i>
        <span>${Utils.escapeHTML(text)}</span>
      </span>`;
  }

  /**
   * Open the modal of a request. While it runs, the steps show what each is doing and,
   * as the server reports through the updates WebSocket that it ended, what happened;
   * without the WebSocket, they are all shown at the end. The same modal then shows the
   * result.
   * @param {!Object} action - The request, one of `ACTIONS`.
   * @param {!FormData} formData - What is sent, to which the ID of its progress is added.
   * @returns {function(number, ?Object)} - To call with the status and data of the
   *     response.
   * @private
   */
  #startProgress(action, formData) {
    const progressId =
      globalThis.crypto?.randomUUID?.() ??
      `${Date.now()}-${Math.random().toString(16).slice(2)}`;
    formData.append("progressId", progressId);
    // A new observation has none yet.
    const id = formData.get("hiddenObservationIdInput") || null;
    const ended = [];
    let running = this.renderRunning(action, ended, id);

    this.#modal.show({
      ...running,
      // Nothing closes it while the request runs: closing would not stop the
      // request, only lose its result. Esc closes it again once the result is in.
      backdrop: "static",
      keyboard: false,
      // One block that grows and shrinks with what it shows, never a scrollbar of
      // its own: a scrollable body flashes one while the height animates.
      dialogClasses: ["modal-dialog-centered", "modal-lg", "gpp-result-dialog"],
    });

    const onProgress = ({ detail }) => {
      if (detail?.progress_id !== progressId) return;
      ended.push(detail);
      const { footer: before } = running;
      running = this.renderRunning(action, ended, id);
      const { body, footer } = running;
      // Drawn again, its icon would blink.
      this.#modal.update({ body, smooth: true, ...(footer !== before && { footer }) });
    };
    document.addEventListener("gpp:progress", onProgress);

    return (status, data) => {
      document.removeEventListener("gpp:progress", onProgress);
      this.#modal.allowEscape();
      this.#modal.update({
        ...(Array.isArray(data?.messages)
          ? this.renderResult(action, data)
          : GPPController.#renderUnexpected(status, data)),
        footer: "",
        smooth: true,
      });
    };
  }

  /**
   * The modal for a response that does not say what happened to each step.
   * @param {number} status - HTTP status code of the response.
   * @param {?Object} data - The response data.
   * @returns {{title: string, body: string}} - HTML for the modal.
   * @private
   */
  static #renderUnexpected(status, data) {
    const isOk = status >= 200 && status < 300;
    return {
      title: isOk
        ? GPPController.#renderTitle("warning", "Unable to confirm the result")
        : GPPController.#renderTitle("danger", `Request failed (${status})`),
      body: `
        <p>${isOk ? "We received an unexpected response. Check the observation before trying again." : "An error occurred."}</p>
        <pre class="p-3 mb-0 rounded small text-wrap"><code>${Utils.escapeHTML(JSON.stringify(data, null, 2) ?? "")}</code></pre>`,
    };
  }

  /**
   * Resets and updates both normal and ToO observation lists for the given program ID.
   * @param {string} programId  Program identifier.
   * @param {{keepForm: (boolean|undefined)}} [options] - `keepForm` to leave what is
   *     selected, and its form, as they are, if GPP still has it.
   * @returns {Promise<void>}
   * @private
   */
  async #resetAndUpdateObservations(programId, { keepForm = false } = {}) {
    const selection = keepForm ? this.#view.render("getSelection") : null;
    // A form still on its way belongs to what is no longer selected.
    if (!keepForm) this.#formFor = null;
    this.#view.render("disableObservationButtons");

    // Reset the observation lists.
    this.#view.render("resetNormalObservations", { keepForm });
    this.#view.render("resetTooObservations", { keepForm });

    // Show loading states.
    this.#view.render("normalObservationsLoading");
    this.#view.render("tooObservationsLoading");

    // Fetch observations and approved configurations again.
    const answered = await this.#model.fetchObservations(programId);
    await this.#model.fetchTooConfigurations(programId);
    // Another program was picked meanwhile: its own lists are on their way.
    const picked = this.#model.activeProgram;
    if (picked && picked.id !== programId) return;

    // Update both lists in one go.
    this.#view.render("updateNormalObservations", {
      observations: this.#model.normalObservationsList,
    });
    this.#view.render("updateTooConfigurations", {
      configurations: this.#model.tooConfigurationsList,
      targets: this.#model.tooConfigurationTargets,
    });

    // Remove loading states.
    this.#view.render("normalObservationsLoaded");
    this.#view.render("tooObservationsLoaded");

    if (selection) this.#restoreSelection(selection, answered);
  }

  /**
   * Select again what was selected before its list was loaded again, with its form as
   * the user left it. An observation deleted since leaves no form, and one that is
   * being or was executed since shows its own, which cannot be edited.
   * @param {!Object} selection - What was selected.
   * @param {boolean} answered - Whether GPP gave the observations.
   * @private
   */
  #restoreSelection(selection, answered) {
    this.#view.render("restoreSelection", selection);
    // Without an answer, or of a ToO configuration, there is nothing to compare.
    if (!answered || !selection.normal) return;

    const observation = this.#model.getNormalObservation(selection.normal);
    if (!observation) {
      this.#view.render("disableObservationButtons");
      this.#view.render("clearObservationForm");
    } else if (GPPView.isLocked(observation)) {
      this.#selectNormalObservation(selection.normal);
    }
  }

  async #saveObservation() {
    // const observation = this.#model.activeObservation;

    const formData = this.#view.render("getFormData");

    if (formData == null) {
      this.#showMissingFormModal(
        "Missing Form Data",
        "No form data available to save observation to GOATS.",
      );
      // Don't refresh observations or disable buttons, just return.
      return;
    }

    const finish = this.#startProgress(GPPController.ACTIONS.save, formData);

    // Attempt to save the observation.
    const { status, data } = await this.#model.saveNormalObservation(formData);

    finish(status, data);
    await this.#reloadObservations(data);
  }

  /**
   * First-time initialization: fetch programs then ask view to render.
   * @async
   * @return {Promise<void>}
   */
  async init() {
    const { status, detail } = await this.#model.isReachable();
    if (status !== 200) {
      // Build toast.
      const notification = {
        label: "GPP Communication Error",
        message: detail ?? "Unknown error, please try again later.",
        color: "danger",
      };
      this.#toast.show(notification);
      // Exit and do nothing else.
      return;
    }
    this.#view.render("programsLoading");
    await this.#model.fetchEnums();
    await this.#model.fetchPrograms();

    // Check if programs are available.
    const programsList = this.#model.programsList;
    this.#view.render("updatePrograms", { programs: programsList });
    this.#view.render("programsLoaded");
  }

  /**
   * Fired when the user picks a program.
   * @private
   */
  async #selectProgram(programId) {
    // Set the active program in the model.
    this.#model.getProgram(programId);
    await this.#resetAndUpdateObservations(programId);
  }

  async #selectNormalObservation(observationId) {
    this.#formFor = observationId;
    this.#view.render("clearObservationForm");
    const observation = this.#model.getNormalObservation(observationId);
    const fieldOptions = this.#model.enumFieldOptions();

    // A long slit observation offers what the observatory offers with its
    // grating, as a new one does, so the options come from GPP first.
    const modes = observation?.observingMode ?? {};
    const key = ["gmosNorthLongSlit", "gmosSouthLongSlit"].find((k) => modes[k]?.grating);
    if (key) {
      this.#view.render("observationFormLoading", "Loading the observation...");
      const configOptions = await this.#model.fetchConfigOptions(modes.instrument);
      // Something else was picked while these options were on their way.
      if (this.#formFor !== observationId) return;
      Object.assign(
        fieldOptions,
        this.#model.longSlitFieldOptions(key, modes[key].grating, configOptions),
      );
    }

    this.#view.render("updateNormalObservation", { observation, fieldOptions });
  }

  /**
   * Fired when the user picks an approved ToO configuration. The form is filled
   * with what was approved, and the choices the configuration leaves open are
   * narrowed down to what the instrument actually supports.
   * @param {string} configurationId
   * @private
   */
  async #selectTooConfiguration(configurationId) {
    this.#formFor = configurationId;
    const configurationRequest = this.#model.getTooConfiguration(configurationId);
    const instrument =
      configurationRequest?.configuration?.observingMode?.instrument;

    // The options come from GPP, so nothing can be created until they land.
    this.#view.render("observationFormLoading");
    this.#view.render("disableTooButtons");
    let creatable = false;
    try {
      const configOptions = await this.#model.fetchConfigOptions(instrument);
      // Something else was picked while these options were on their way.
      if (this.#formFor !== configurationId) return;
      const { observation, fieldOptions } = this.#model.buildConfigurationObservation(
        configurationRequest,
        configOptions,
      );
      // The instrument options narrow down what the enums offer.
      creatable = this.#view.render("updateTooConfiguration", {
        observation,
        fieldOptions: { ...this.#model.enumFieldOptions(), ...fieldOptions },
      });
    } finally {
      // What was picked instead set the buttons for itself, and a form missing
      // GPP's choices cannot be created.
      if (this.#formFor === configurationId && creatable) {
        this.#view.render("enableTooButtons");
      }
    }
  }
}

/**
 * Application for interacting with the GPP.
 * @class
 */
class GPP {
  static #defaultOptions = {};

  #options;
  #model;
  #template;
  #view;
  #controller;

  /**
   * Bootstraps a complete GPP widget inside the given element.
   * @param {HTMLElement} parentElement  Where the widget should be rendered.
   * @param {Object=}     options        Optional config overrides.
   */
  constructor(parentElement, options = {}) {
    const dataset = parentElement.dataset;
    this.#options = {
      ...GPP.#defaultOptions,
      ...options,
      api: window.api,
      toast: window.toast,
      modal: window.modal,
      userId: dataset.userId,
      facility: dataset.facility,
      targetId: dataset.targetId,
      targetName: dataset.targetName,
      targetRa: dataset.targetRa,
      targetDec: dataset.targetDec,
    };
    this.#model = new GPPModel(this.#options);
    this.#template = new GPPTemplate(this.#options);
    this.#view = new GPPView(this.#template, parentElement, this.#options);
    this.#controller = new GPPController(
      this.#model,
      this.#view,
      this.#options,
    );
  }

  /**
   * Initialise the widget (fetch data & render UI).
   *
   * @async
   * @return {Promise<void>}
   */
  async init() {
    await this.#controller.init();
  }
}
