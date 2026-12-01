/**
 * Class representing the observation form UI.
 */
class ObservationForm {
  #container;
  #form;
  #handlers;
  #readOnly;
  #allowStateEdit;
  #mode;
  #callbacks;
  #target;
  #fieldOptions;
  #sections = [];
  #schedulingWindowsEditor;
  #finderChartEditor;
  #offsetVariantEditor;
  #spatialOffsetsEditor;
  /** The spatial offsets as the form opened with them, to send them only once changed. */
  #spatialOffsetsRead = null;

  /** ToO activations GPP runs uninterrupted, fixing the scheduling mode. */
  static #UNINTERRUPTIBLE_ACTIVATIONS = ["RAPID", "INTERRUPTING"];

  /**
   * Create an ObservationForm.
   * @param {HTMLElement} parentElement - The container to render the form into.
   * @param {Object} [options] - Optional configuration.
   * @param {Object=} options.observation - Initial observation data.
   * @param {"normal"|"too"} [options.mode="normal"] - Observation mode.
   * @param {boolean} [options.readOnly=false] - If true, disables all inputs.
   * @param {boolean} [options.allowStateEdit=false] - If true, keeps the State
   *   field editable even when the form is read-only.
   * @param {Object=} options.target - Selected target info ({name, ra, dec}) used
   *   by override fields to display the target's value when locked.
   * @param {Object=} options.fieldOptions - Choices for the fields declaring
   *   `optionsFrom`, keyed by that name. Used when creating an observation from
   *   an approved configuration, where the instrument options come from GPP, and
   *   where `filterWavelengths` gives, by filter, the wavelengths it passes and
   *   the one recommended, and `defaultWavelengthDithers` the λ dithers GPP
   *   takes when none is given.
   */
  constructor(
    parentElement,
    {
      observation = null,
      mode = "normal",
      readOnly = false,
      allowStateEdit = false,
      target = null,
      fieldOptions = {},
      callbacks = {},
    } = {},
  ) {
    this.#container = parentElement;
    this.#form = null;
    this.#readOnly = readOnly;
    this.#allowStateEdit = allowStateEdit;
    //this.#readOnly = true;
    this.#mode = mode;
    this.#target = target ?? {};
    this.#fieldOptions = fieldOptions ?? {};
    this.#callbacks = callbacks ?? {};

    // Register special handlers like brightness, sourceProfile etc.
    this.#handlers = {
      handlePosAngleConstraint: (meta, raw) => {
        // Need to wrap to preserve layout and match rest.
        const div = Utils.createElement("div", "mt-3");
        new PosAngleEditor(div, {
          data: raw ?? {},
          meta: meta ?? {},
          readOnly: this.#readOnly,
        });
        return [div];
      },
      handleExposureMode: (meta, raw) => {
        const div = Utils.createElement("div", "mt-3");
        new ExposureModeEditor(div, {
          data: raw ?? {},
          mode: meta.mode,
          // `meta.readOnly` names the mode it applies to, like any other field.
          readOnly: this.#readOnly || this.#appliesToMode(meta.readOnly),
        });
        return [div];
      },
      handleElevationRange: (meta, raw) => {
        const div = Utils.createElement("div", "mt-3");
        new ElevationRangeEditor(div, {
          data: raw ?? {},
          readOnly: this.#readOnly,
        });
        return [div];
      },
      handleSourceProfile: (meta, raw) => {
        const div = Utils.createElement("div", "mt-3");
        new SourceProfileEditor(div, {
          data: raw ?? {},
          debug: true,
          readOnly: this.#readOnly,
        });
        return [div];
      },
      handleBrightnessInputs: (meta, raw) => {
        const div = Utils.createElement("div", "mt-3");
        new BrightnessesEditor(div, {
          data: raw ?? [],
          // What GPP accepts, when the form was given it.
          bands: this.#fieldOptions.bands,
          units: this.#fieldOptions.units,
          readOnly: this.#readOnly,
        });
        return [div];
      },
      handleSchedulingWindowsInputs: (meta, raw) => {
        const div = Utils.createElement("div", "mt-3");
        this.#schedulingWindowsEditor = new SchedulingWindowsEditor(div, {
          data: raw ?? [],
          readOnly: this.#readOnly,
        });
        return [div];
      },
      handleSpatialOffsets: (meta, raw) => {
        const div = Utils.createElement("div", meta.colSize);
        this.#spatialOffsetsEditor = new SpatialOffsetsEditor(div, {
          data: raw ?? {},
          labelText: meta.labelText,
          readOnly: this.#readOnly,
        });
        this.#spatialOffsetsRead = JSON.stringify(this.#spatialOffsetsEditor.getValues());
        return [div];
      },
      handleWavelengthDithersList: (meta, raw) => {
        // Exactly as GPP has them, not rounded; whole numbers keep one decimal.
        const values = (raw ?? []).map(({ nanometers }) => {
          const value = Number(nanometers);
          return Number.isInteger(value) ? value.toFixed(1) : String(value);
        });
        const field = this.#createFormField({ ...meta, value: values.join(", ") });
        const input = field.querySelector("input");
        if (input) input.dataset.read = values.join(", ");
        return [field];
      },
      handleScienceBand: (meta, raw) => {
        const div = Utils.createElement("div", "col-lg-6");
        if (!observation) return [div];
        const allocations = Utils.getByPath(observation, meta.allocationsPath);
        const timeCharge = Utils.getByPath(observation, meta.timeChargePath);
        new ScienceBandEditor(div, {
          data: [raw ?? null, allocations, timeCharge],
          readOnly: this.#readOnly,
        });
        return [div];
      },
      handleFinderCharts: (meta, raw) => {
        const div = Utils.createElement("div", "mt-0");
        this.#finderChartEditor = new FinderChartEditor(div, {
          data: raw ?? [],
          callbacks: this.#callbacks,
          readOnly: this.#readOnly,
        });
        return [div];
      },
      handleOffsetVariant: (meta, raw) => {
        const div = Utils.createElement("div", "mt-3");
        this.#offsetVariantEditor = new OffsetVariantEditor(div, {
          data: raw ?? {},
          readOnly: this.#readOnly,
        });
        return [div];
      },
    };

    if (observation) {
      this.load(observation);
    }
  }

  /**
   * Load and render form with observation data.
   * @param {Object} observation - Observation data to populate.
   */
  load(observation) {
    this.clear();

    const form = Utils.createElement("form", ["row", "g-3"]);
    this.#form = form;

    // An observation GOATS cannot edit says so before anything else.
    const unsupported = ObservationForm.unsupportedMode(observation);
    if (this.#mode === "normal" && unsupported) {
      form.append(ObservationForm.#unsupportedNotice(unsupported));
    }

    const allFields = this.#getMergedFields(observation);
    this.#appendFields(form, allFields, observation);
    this.#bindSchedulingMode();
    this.#bindCentralWavelength();
    this.#showDefaultWavelengthDithers();

    this.#openIncompleteSections();

    this.#container.appendChild(form);
  }

  /**
   * The observing mode of an observation that GOATS cannot edit, because it has
   * no fields for that mode and the server cannot save it. A calibration is not
   * edited but for its state, which any mode allows, and an observation with no
   * mode yet is left as it is.
   * @param {?Object} observation - The observation.
   * @returns {?string} The mode, e.g. "GMOS_NORTH_IFU", or null.
   */
  static unsupportedMode(observation) {
    const mode = observation?.observingMode?.mode;
    if (!mode || observation?.calibrationRole) return null;
    return Object.hasOwn(FIELD_CONFIGS, mode) ? null : mode;
  }

  /**
   * The note above the form of an observation GOATS cannot edit.
   * @param {string} mode - Its observing mode.
   * @returns {!HTMLElement}
   * @private
   */
  static #unsupportedNotice(mode) {
    const col = Utils.createElement("div", ["col-12"]);
    col.innerHTML = `
      <div class="alert alert-info d-flex gap-2 align-items-baseline mb-0" role="note">
        <i class="fa-solid fa-circle-info" aria-hidden="true"></i>
        <span>GOATS cannot edit ${Utils.escapeHTML(Formatters.observingModeName(mode))} observations yet.</span>
      </div>`;
    return col;
  }

  /**
   * Fix the scheduling mode at UNINTERRUPTIBLE while the ToO activation is
   * RAPID or INTERRUPTING, as GPP does.
   *
   * The disabled select is not submitted, so GPP sets the mode itself.
   * @private
   */
  #bindSchedulingMode() {
    const activation = this.#form.querySelector("#tooActivationSelect");
    const mode = this.#form.querySelector("#schedulingModeSelect");
    if (!activation || !mode || mode.disabled) return;

    const sync = () => {
      const fixed = ObservationForm.#UNINTERRUPTIBLE_ACTIVATIONS.includes(
        activation.value,
      );
      if (fixed) mode.value = "UNINTERRUPTIBLE";
      mode.disabled = fixed;
      mode.title = fixed
        ? "Choose a ToO activation other than Rapid or Interrupting to change the scheduling mode."
        : "";
    };
    activation.addEventListener("change", sync);
    sync();
  }

  /**
   * Choosing a filter for a new long slit observation puts in the central
   * wavelength the observatory recommends with it, or leaves the field to be
   * answered when it recommends none the filter passes. A wavelength the user
   * typed stays. The field is outlined, without stopping anybody, when the filter
   * does not pass the wavelength.
   * @private
   */
  #bindCentralWavelength() {
    const wavelengths = this.#fieldOptions.filterWavelengths;
    const filter = this.#form.querySelector("#filterSelect");
    const input = this.#form.querySelector("#centralWavelengthInput");
    if (!wavelengths || !filter || !input) return;

    // Whether the wavelength is one the user typed, rather than one put in.
    let typed = false;

    // Outline the wavelength when the filter does not pass it, with no note under
    // it, as the form's other fields. Missing is the form's to outline.
    const check = () => {
      const passes = wavelengths[filter.value];
      const value = input.value.trim();
      const outside =
        value !== "" &&
        passes != null &&
        !(Number(value) >= passes.min && Number(value) <= passes.max);
      input.setAttribute("aria-invalid", String(outside));
      if (outside) input.classList.add("border-danger");
      else Utils.recheckRequired(input);
    };

    filter.addEventListener("change", () => {
      const passes = wavelengths[filter.value];
      if (passes && !typed) input.value = passes.recommended ?? "";
      check();
    });
    input.addEventListener("input", () => {
      typed = input.value.trim() !== "";
      check();
    });
    check();
  }

  /**
   * Show the λ dithers GPP takes when none is given, as the field's placeholder:
   * they are GPP's to apply, so they are not sent.
   * @private
   */
  #showDefaultWavelengthDithers() {
    const dithers = this.#fieldOptions.defaultWavelengthDithers;
    const input = this.#form.querySelector("#wavelengthDithersInput");
    if (!dithers?.length || !input) return;
    input.placeholder = dithers.map((nanometers) => nanometers.toFixed(1)).join(", ");
  }

  /**
   * Open the sections still holding something to answer.
   *
   * Only while the form is being drawn, and before it reaches the page: a
   * section closed afterwards stays closed, however much is left inside it.
   * @private
   */
  #openIncompleteSections() {
    this.#sections.forEach(({ body, setExpanded }) => {
      if (!body.querySelector('[aria-required="true"].border-danger')) return;
      body.classList.add("show");
      setExpanded(true);
    });
  }

  /**
   * Whether a field setting naming a mode applies to the one the form is in.
   *
   * `readOnly`, `required`, `showIfMode` and `lockOverrideInMode` are all
   * written the same way: the mode they apply to, or "both".
   *
   * @param {string=} spec - The mode the setting names.
   * @returns {boolean}
   * @private
   */
  #appliesToMode(spec) {
    return spec === "both" || spec === this.#mode;
  }

  /**
   * Clear the form UI.
   */
  clear() {
    this.#container.innerHTML = "";
    this.#form = null;
    this.#sections = [];
    // Only imaging modes build this editor, so drop the stale reference or a
    // later long-slit form would still submit the previous offset variant.
    this.#offsetVariantEditor = null;
    this.#spatialOffsetsEditor = null;
    this.#spatialOffsetsRead = null;
  }

  /**
   * Toggle read-only state for all form fields.
   * @param {boolean} flag - Whether the form should be read-only.
   */
  toggleReadOnly(flag) {
    this.#readOnly = flag;
    if (!this.#form) return;

    this.#form
      .querySelectorAll("input,select,textarea,button")
      .forEach((el) => {
        if (el.tagName === "BUTTON") {
          el.classList.toggle("d-none", flag);
        } else {
          el.disabled = flag;
        }
      });
  }

  /**
   * Append rendered fields to the form.
   * @param {HTMLElement} form - The form container.
   * @param {Array<Object>} fields - Field metadata.
   * @param {Object} observation - The current observation data.
   * @private
   */
  #appendFields(form, fields, observation) {
    // By default, fields are appended directly to the form.
    // Once we hit a `meta.section`, we switch to that section's body.
    form.id = "profile-accordion";
    let currentSectionBody = form;

    fields.forEach((meta) => {
      // Skip field if showIfMode is incompatible with current mode.
      if (meta.showIfMode && !this.#appliesToMode(meta.showIfMode)) {
        return;
      }

      // Handle section headers: create header + collapsible body.
      if (meta.section) {
        const { header, body, setExpanded } = this.#createSectionWithBody(
          meta.section,
          form,
        );
        this.#sections.push({ body, setExpanded });
        form.append(header);
        form.append(body);

        // From now on, append all fields into this section body
        currentSectionBody = body;
        return;
      }

      const raw = Utils.getByPath(observation, meta.path);

      // Handle special field handlers.
      if (meta.handler) {
        const handler = this.#handlers[meta.handler];
        if (handler) {
          const elements = handler(meta, raw) ?? [];
          elements.forEach((el) => currentSectionBody.append(el));
        }
        return;
      }

      let value = raw;
      // Assign raw value from lookup or format if applicable. A field may be
      // empty when it comes from an approved configuration, and a formatter has
      // nothing to format then.
      if (meta.lookup) value = meta.lookup[raw] ?? raw ?? "";
      if (meta.formatter) value = value == null ? "" : meta.formatter(value);

      // Fields whose choices GPP decides, such as the FPUs that go with an
      // approved disperser. An empty list means they never arrived, so the
      // form falls back to the choices it ships with.
      const given = [meta.optionsFrom ?? []]
        .flat()
        .map((name) => this.#fieldOptions[name])
        .find((choices) => choices?.length);
      let options = given ?? meta.options ?? [];
      if (meta.emptyOption && !options.some((option) => option.value === "")) {
        options = [{ value: "", labelText: meta.emptyOption }, ...options];
      }
      if (meta.id === "workflowState") {
        options = ObservationForm.#allowedStates(options, observation?.workflow);
      }

      currentSectionBody.append(
        this.#createFormField({ ...meta, value, options }),
      );
    });
  }

  /**
   * Keep only the states the user may set an observation to, and the one it is
   * in. GPP lists them as its valid transitions. Without that list, as for a new
   * observation, or while GPP is recalculating it, the form's own choices stand.
   * @param {!Array<{value: string, labelText: string, disabled: (boolean|undefined)}>} states
   *     Every state, with those only GPP sets disabled.
   * @param {?Object} workflow - The workflow of the observation.
   * @returns {!Array<{value: string, labelText: string}>} The states to show.
   * @private
   */
  static #allowedStates(states, workflow) {
    const current = workflow?.value?.state;
    const isReady = (workflow?.calculationState ?? "READY") === "READY";
    const transitions = isReady ? workflow?.value?.validTransitions : null;
    return states
      .filter(
        ({ value, disabled }) =>
          value === current ||
          (transitions ? transitions.includes(value) : !disabled),
      )
      .map(({ value, labelText }) => ({ value, labelText }));
  }

  /**
   * Create a section header with a collapse toggle and a body container.
   *
   * The header is a flex row with the title on the left and a collapse icon on the right.
   * The body is a <div class="collapse [show] mt-2"> that will contain all the fields
   * belonging to this section.
   *
   * @param {string} text - Section title.
   * @returns {{header: HTMLElement, body: HTMLElement,
   *     setExpanded: function(boolean): void}}
   * @private
   */
  #createSectionWithBody(text, form) {
    // Build a stable id from the section text
    const normalizedSection = text.toLowerCase().replace(/\s+/g, "-");
    const collapseId = `section-${normalizedSection}`;

    const header = Utils.createElement("div", [
      "d-flex",
      "align-items-center",
      "justify-content-between",
      "mt-4",
      "mb-0",
    ]);

    const h = Utils.createElement("h5", ["mb-0", "d-flex", "align-items-center"]);
    h.textContent = text;

    const toggleBtn = Utils.createElement("button", ["btn", "p-0"]);
    toggleBtn.type = "button";
    toggleBtn.setAttribute("data-bs-toggle", "collapse");
    toggleBtn.setAttribute("data-bs-target", `#${collapseId}`);
    toggleBtn.setAttribute("aria-controls", collapseId);

    const bodyClasses = Array.from(form.classList);
    bodyClasses.push("collapse");

    if (text === "Details") {
      bodyClasses.push("show");
    }

    const body = Utils.createElement("div", bodyClasses);
    body.id = collapseId;

    const setExpandedState = (expanded) => {
      toggleBtn.setAttribute("aria-expanded", String(expanded));
      toggleBtn.innerHTML = expanded
        ? `<i class="fa-solid fa-chevron-up"></i>`
        : `<i class="fa-solid fa-chevron-down"></i>`;
    };

    const initiallyExpanded = body.classList.contains("show");
    setExpandedState(initiallyExpanded);

    body.addEventListener("show.bs.collapse", () => {
      setExpandedState(true);
    });

    body.addEventListener("hide.bs.collapse", () => {
      setExpandedState(false);
    });

    header.append(h, toggleBtn);
    header.addEventListener("click", (event) => {
      if (event.target === toggleBtn || toggleBtn.contains(event.target)) {
        return;
      }
      toggleBtn.click();
    });

    return { header, body, setExpanded: setExpandedState };
  }
  /**
   * Create a form field from metadata.
   * @param {Object} field - Field configuration metadata.
   * @param {string} field.id - Field ID.
   * @param {*} field.value - Initial field value.
   * @param {string=} field.labelText - Field label.
   * @param {string=} field.prefix - Optional prefix text.
   * @param {string=} field.suffix - Optional suffix text.
   * @param {string=} field.element - Element type: input, textarea, or select.
   * @param {string=} field.type - Input type (e.g., "number", "text").
   * @param {string=} field.colSize - Bootstrap column class.
   * @param {string=} field.readOnly - Whether the field is read-only in what mode.
   * @param {string=} field.required - Mode ("normal", "too" or "both") in which the
   *     field has to be filled in. It is outlined while it is empty.
   * @param {boolean=} field.hasOverride - If true, field has a "target" (bullseye)
   *     button inside the input group. When active (locked), the field shows the
   *     selected target's value but stays disabled, so it is not submitted and the
   *     serializer falls back to the target value. When inactive, the value is
   *     editable and the custom value is submitted.
   * @param {string=} field.overridePlaceholder - Placeholder shown when field is locked.
   *     E.g. "Using selected target's RA".
   * @param {string=} field.lockOverrideInMode - Mode ("normal", "too", or "both") in which
   *     the override starts locked (using the target's value). The toggle still lets the
   *     user unlock to edit and lock again.
   * @param {string=} field.targetValueKey - Key into the form's target info
   *     ({name, ra, dec}) whose value is displayed while the override is locked.
   * @param {Array<string|{labelText: string, value: string}>=} field.options - Options for a
   * select element.
   * @param {Array<string>=} field.datalist - Suggested values rendered as a
   *     <datalist> for an input element. The input stays free-text.
   * @returns {!HTMLElement}
   * @private
   */
  #createFormField({
    id,
    value = "",
    labelText = null,
    prefix = null,
    suffix = null,
    element = "input",
    type = "text",
    colSize = "col-md-6",
    readOnly = undefined,
    required = undefined,
    hasOverride = false,
    overridePlaceholder = "Using selected target's value",
    lockOverrideInMode = undefined,
    targetValueKey = undefined,
    options = [],
    datalist = [],
  }) {
    const elementId = `${id}${Utils.capitalizeFirstLetter(element)}`;

    // The selected target's value shown while the override is locked.
    const targetValue = targetValueKey
      ? (this.#target?.[targetValueKey] ?? "")
      : "";

    // Handle creating a hidden input and return early to avoid breaking layout.
    if (type === "hidden") {
      const input = Utils.createElement("input");
      input.type = type;
      input.id = elementId;
      input.name = elementId;
      input.value = value;
      return input;
    }

    const col = Utils.createElement("div", [colSize]);

    // Apply read-only state if applicable.
    const isReadOnly =
      (this.#readOnly && !(this.#allowStateEdit && labelText === "State")) ||
      this.#appliesToMode(readOnly);
    const isRequired = this.#appliesToMode(required);

    // Whether the override should start locked (using the target's value) for the
    // current mode. The toggle still lets the user unlock and re-lock afterwards.
    const startLocked =
      hasOverride && !isReadOnly && this.#appliesToMode(lockOverrideInMode);

    // Create label (the override toggle lives inside the input group instead).
    if (labelText) {
      const label = Utils.createElement("label", ["form-label", "mb-1"]);
      label.htmlFor = elementId;
      label.textContent = labelText;
      if (isRequired) {
        label.title = "Required";
      }
      col.append(label);
    }

    // Create form control.
    let control;
    if (element === "textarea") {
      control = Utils.createElement("textarea", ["form-control"]);
      control.rows = 3;
      control.value = value;
    } else if (element === "input") {
      control = Utils.createElement("input", ["form-control"]);
      control.type = type;
      if (control.type === "number") {
        control.step = "any"; // Allow decimals.
      }
      control.value = value;
    } else if (element === "select") {
      control = Utils.createElement("select", ["form-select"]);
      const items = [...options];
      // Keep a stored value the options do not carry, so an existing
      // observation never renders as a different setup than it has.
      const hasValue = items.some(
        (opt) => (typeof opt === "string" ? opt : opt.value) === value,
      );
      if (value !== "" && value != null && !hasValue) {
        items.unshift({ value, labelText: String(value) });
      }
      items.forEach((opt) => {
        const optionEl = Utils.createElement("option");
        if (typeof opt === "string") {
          optionEl.value = opt;
          optionEl.textContent = opt;
        } else {
          optionEl.value = opt.value;
          optionEl.textContent = opt.labelText;
          if (opt.disabled) {
            optionEl.disabled = true;
          }
        }
        if (optionEl.value === value) {
          optionEl.selected = true;
        }
        control.appendChild(optionEl);
      });
    } else {
      console.error("Unsupported element:", element);
      return col;
    }

    control.id = elementId;
    control.name = elementId;
    control.disabled = isReadOnly;
    // The state as read, to tell on saving whether the user changed it.
    if (elementId === "workflowStateSelect") control.dataset.read = value ?? "";

    // Ask for what has to be answered, but never for what cannot be typed.
    if (isRequired && !isReadOnly) {
      Utils.markRequired(control);
    }

    // Suggested values that still allow typing an arbitrary one.
    let datalistEl = null;
    if (element === "input" && datalist.length) {
      datalistEl = Utils.createElement("datalist");
      datalistEl.id = `${elementId}Options`;
      datalist.forEach((opt) => {
        const optionEl = Utils.createElement("option");
        optionEl.value = opt;
        datalistEl.append(optionEl);
      });
      control.setAttribute("list", datalistEl.id);
    }

    // Override toggle: a "target" (bullseye) button inside the input group that
    // switches the field between the selected target's value and a custom value.
    let overrideButton = null;
    if (hasOverride && !isReadOnly) {
      overrideButton = this.#createOverrideToggle(control, {
        elementId,
        targetValue,
        value,
        overridePlaceholder,
        startLocked,
      });
    }

    // Wrap and append.
    col.append(
      this.#wrapWithGroup(control, { prefix, suffix, overrideButton }),
    );
    if (datalistEl) col.append(datalistEl);
    return col;
  }

  /**
   * Create the "target" (bullseye) override toggle for a field.
   *
   * The returned button is rendered as the leading input-group addon. When active
   * (locked) the control shows the selected target's value but stays disabled, so
   * it is not submitted and the serializer falls back to the target value; when
   * inactive the control is editable with a custom value.
   *
   * @param {HTMLElement} control - The field's input/textarea control.
   * @param {Object} options
   * @param {string} options.elementId - The control's DOM id (used for the button id).
   * @param {string} options.targetValue - The selected target's value shown when locked.
   * @param {string} options.value - The custom value restored when unlocked.
   * @param {string} options.overridePlaceholder - Placeholder shown while locked.
   * @param {boolean} options.startLocked - Whether the toggle starts locked.
   * @returns {!HTMLElement} The toggle button.
   * @private
   */
  #createOverrideToggle(
    control,
    { elementId, targetValue, value, overridePlaceholder, startLocked },
  ) {
    // Styled as an input-group addon (not a full button); only the bullseye icon
    // changes color: primary when active, secondary when inactive.
    const button = Utils.createElement("button", ["input-group-text"]);
    button.type = "button";
    button.id = `${elementId}Toggle`;
    button.innerHTML = `<i class="fa-solid fa-location-crosshairs fa-lg"></i>`;

    // Keep the target's value legible while the field is disabled: `.text-body`
    // uses `!important`, overriding the faded `:disabled` color from the theme.

    const applyLocked = (locked) => {
      button.dataset.locked = locked ? "true" : "false";
      // FontAwesome swaps the <i> for an <svg> (fill: currentColor), so set the
      // color on the button itself and let the icon inherit it.
      button.classList.toggle("text-primary", locked);
      button.classList.toggle("text-secondary", !locked);
      if (locked) {
        // Use the target's value: show it but keep the input disabled so it is
        // not submitted and the serializer falls back to the target value.
        control.disabled = true;
        control.placeholder = overridePlaceholder;
        control.value = targetValue;
        button.title =
          "Using the target's value. Click to enter a custom value.";
      } else {
        // Use a custom value: restore the editable value.
        control.disabled = false;
        control.placeholder = "";
        control.value = value;
        button.title = "Using a custom value. Click to use the target's value.";
      }
    };

    applyLocked(startLocked);

    button.addEventListener("click", () => {
      const wasLocked = button.dataset.locked === "true";
      applyLocked(!wasLocked);
      if (wasLocked) control.focus();
    });

    return button;
  }

  /**
   * Wrap form control in input group for prefix/suffix.
   * @param {HTMLElement} control - Form control.
   * @param {Object} options
   * @param {string=} options.prefix - Prefix text.
   * @param {string=} options.suffix - Suffix text.
   * @param {HTMLElement=} options.overrideButton - Optional "target" toggle button
   *     rendered as the leading input-group addon.
   * @returns {HTMLElement}
   * @private
   */
  #wrapWithGroup(control, { prefix, suffix, overrideButton = null }) {
    if (!prefix && !suffix && !overrideButton) return control;

    const group = Utils.createElement("div", ["input-group"]);
    if (overrideButton) group.append(overrideButton);
    if (prefix) {
      const pre = Utils.createElement("span", ["input-group-text"]);
      pre.textContent = prefix;
      group.append(pre);
    }
    group.append(control);
    if (suffix) {
      const post = Utils.createElement("span", ["input-group-text"]);
      post.textContent = suffix;
      group.append(post);
    }
    return group;
  }

  /**
   * Merge shared and instrument-specific fields for an observation.
   * @param {Object} observation - The observation payload.
   * @returns {Array<Object>} Full list of field metadata entries.
   * @private
   */
  #getMergedFields(observation) {
    const sharedFields = SHARED_FIELDS;
    const mode = observation?.observingMode?.mode;
    // Each mode places the position angle among its own fields; an observation
    // in a mode GOATS has no fields for, or with no mode yet, still shows it.
    const instrumentFields = FIELD_CONFIGS[mode] ?? [POS_ANGLE_FIELD];

    if (!FIELD_CONFIGS.hasOwnProperty(mode)) {
      console.warn(
        `Unsupported observing mode: "${mode}". No instrument-specific fields will be rendered.`,
      );
    }

    return [...sharedFields, ...instrumentFields];
  }
  getData() {
    if (!this.#form) return null;

    const formData = new FormData(this.#form);

    // An existing observation's state is sent only when the user changed it.
    // Left as read, GPP keeps it.
    const state = this.#form.querySelector("#workflowStateSelect");
    if (this.#mode === "normal" && state && state.value === state.dataset.read) {
      formData.delete("workflowStateSelect");
    }

    // Calibrations are read-only except for the State field, so flag the request
    // to update only the workflow state on the backend.
    if (this.#allowStateEdit) {
      formData.append("isCalibration", "true");
    }

    // timing windows
    const timingWindows = this.#schedulingWindowsEditor.getValues();
    formData.append("timingWindows", JSON.stringify(timingWindows));

    // finder charts
    const { toAdd, toDelete, toUnassign } =
      this.#finderChartEditor.getPendingChanges();

    const finderCharts = {
      toAdd: toAdd.map((item, index) => ({
        description: item.description ?? "",
        fileKey: `file_${index}`,
        overwrite: Boolean(item.overwrite),
      })),
      toDelete,
      toUnassign,
    };

    formData.append("finderCharts", JSON.stringify(finderCharts));

    // Imaging offset variant: nested generators and offset lists that flat form
    // fields cannot express, so it travels as JSON like the timing windows do.
    if (this.#offsetVariantEditor) {
      formData.append(
        "imagingOffsetVariant",
        JSON.stringify(this.#offsetVariantEditor.getValues()),
      );
    }

    // λ dithers and spatial offsets are sent only when the user changed them.
    // Left as read, GPP keeps what it has, its own defaults included, rather than
    // storing them as the observation's own, which Explore shows as customized.
    // λ dithers cleared are sent empty, so GPP goes back to its own.
    const dithers = this.#form.querySelector("#wavelengthDithersInput");
    if (
      dithers &&
      ObservationForm.#numbers(dithers.value) ===
        ObservationForm.#numbers(dithers.dataset.read)
    ) {
      formData.delete("wavelengthDithersInput");
    }

    // Long slit spatial offsets: a list per offset mode, sent the same way.
    if (this.#spatialOffsetsEditor) {
      const offsets = JSON.stringify(this.#spatialOffsetsEditor.getValues());
      if (offsets !== this.#spatialOffsetsRead) {
        formData.append("spatialOffsets", offsets);
      }
    }

    toAdd.forEach((item, index) => {
      const key = `file_${index}`;
      formData.append(key, item.file);
    });

    return formData;
  }

  /**
   * The numbers of a comma-separated list, so a list typed again with the same
   * numbers ("0, 8" for "0.0, 8.0") does not read as changed.
   * @param {?string} text
   * @returns {string}
   * @private
   */
  static #numbers(text) {
    return String(text ?? "")
      .split(",")
      .map((part) => part.trim())
      .filter(Boolean)
      .map(Number)
      .join(",");
  }
}
