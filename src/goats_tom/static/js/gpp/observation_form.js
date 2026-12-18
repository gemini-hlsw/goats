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
  /** The fields left as they are because GPP did not give their choices. */
  #missingChoices = [];
  #brightnessesEditor = null;
  /** The brightnesses as the form opened with them, to send them only once changed. */
  #brightnessesRead = null;
  /** An imaging observation's exposure editor, one exposure per filter when asked. */
  #imagingExposureEditor = null;
  /** Its exposures as the form opened with them, to send them only once changed. */
  #imagingExposuresRead = null;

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
   *   `optionsFrom`, keyed by that name. In long slit, new or existing, the
   *   instrument options come from GPP, and `filterWavelengths` gives, by
   *   filter, the wavelengths it passes and the one recommended, and
   *   `defaultWavelengthDithers` the λ dithers GPP takes when none is given.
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
        const editor = new ExposureModeEditor(div, {
          data: raw ?? {},
          mode: meta.mode,
          filterLabels: meta.labels,
          // `meta.readOnly` names the mode it applies to, like any other field.
          readOnly: this.#readOnly || this.#appliesToMode(meta.readOnly),
        });
        if (meta.mode === "imaging") {
          this.#imagingExposureEditor = editor;
          this.#imagingExposuresRead = JSON.stringify(editor.getFilterFields());
        }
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
        const { bands, units } = this.#fieldOptions;
        // Without the bands and units GPP accepts, they stay as they are.
        const missing = !bands?.length || !units?.length;
        if (missing && !this.#readOnly) this.#missingChoices.push("Brightnesses");
        this.#brightnessesEditor = new BrightnessesEditor(div, {
          data: raw ?? [],
          bands,
          units,
          readOnly: this.#readOnly || missing,
        });
        this.#brightnessesRead = JSON.stringify(this.#brightnessesEditor.getValues());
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
   * The fields GPP did not give the choices of, which stay as they are.
   * @type {!Array<string>}
   */
  get missingChoices() {
    return [...this.#missingChoices];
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
    // As do the fields whose choices GPP did not give. A form that cannot be
    // edited, an unsupported mode's among them, has none.
    if (this.#missingChoices.length) {
      form.prepend(
        ObservationForm.#missingChoicesNotice(this.#missingChoices, this.#mode === "too"),
      );
    }
    this.#bindSchedulingMode();
    this.#bindCentralWavelength();
    this.#showDefaultWavelengthDithers();
    this.#showCoverage(observation);
    this.#showSkyView(observation);
    this.#showOptionFigures();

    this.#openIncompleteSections();

    this.#container.appendChild(form);
  }

  /**
   * Check the required fields before the form is sent: outline those left
   * empty, open their sections and bring the first into view.
   * @returns {!Array<string>} The names of the empty ones, in form order.
   */
  checkRequired() {
    if (!this.#form) return [];
    this.#imagingExposureEditor?.showIncompleteFilter();
    const missing = Utils.checkRequired(this.#form);
    // A select drawn with Tom Select shows its outline on what is drawn.
    this.#form.querySelectorAll("select").forEach((select) =>
      select.tomselect?.wrapper.classList.toggle(
        "border-danger",
        select.classList.contains("border-danger"),
      ),
    );
    this.#openSectionsWith(missing);
    missing[0]?.scrollIntoView?.({ block: "center" });
    return missing.map(
      (control) =>
        control.labels?.[0]?.textContent ??
        control.getAttribute("aria-label") ??
        control.closest('[class*="col-"]')?.querySelector(".form-label")?.textContent ??
        control.name,
    );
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
    return ObservationForm.#notice(
      `GOATS cannot edit ${Formatters.observingModeName(mode)} observations yet.`,
    );
  }

  /**
   * The note above the form when GPP did not give the choices of some fields,
   * which stay as they are.
   * @param {!Array<string>} labels - Those fields, in the form's order.
   * @param {boolean} creating - Whether the form creates the observation.
   * @returns {!HTMLElement}
   * @private
   */
  static #missingChoicesNotice(labels, creating) {
    const names =
      labels.length > 1 ? `${labels.slice(0, -1).join(", ")} and ${labels.at(-1)}` : labels[0];
    const outcome = creating
      ? "the observation cannot be created"
      : `${labels.length > 1 ? "they" : "it"} cannot be changed`;
    return ObservationForm.#notice(
      `Could not load the choices GPP offers for ${names}, so ${outcome}. Reload the page to try again.`,
    );
  }

  /**
   * A note above the form.
   * @param {string} text
   * @returns {!HTMLElement}
   * @private
   */
  static #notice(text) {
    const col = Utils.createElement("div", ["col-12"]);
    col.innerHTML = `
      <div class="alert alert-info d-flex gap-2 align-items-baseline mb-0" role="note">
        <i class="fa-solid fa-circle-info" aria-hidden="true"></i>
        <span>${Utils.escapeHTML(text)}</span>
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
   * typed stays, as does an existing observation's. The field is outlined,
   * without stopping anybody, when the filter does not pass the wavelength.
   * @private
   */
  #bindCentralWavelength() {
    const wavelengths = this.#fieldOptions.filterWavelengths;
    const filter = this.#form.querySelector("#filterSelect");
    const input = this.#form.querySelector("#centralWavelengthInput");
    if (!wavelengths || !filter || !input) return;

    // Whether the wavelength is the user's own rather than one put in: an
    // existing observation's is, so another filter does not move it, and only
    // outlines it when the filter does not pass it.
    let typed = this.#mode === "normal";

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
   * In a long slit observation, list each filter with what it passes and each
   * slit with the resolution it gives, once their dropdowns are opened; the one
   * chosen shows by its name alone.
   * @private
   */
  #showOptionFigures() {
    const passes = this.#fieldOptions.filterWavelengths;
    const resolutions = this.#fieldOptions.fpuResolutions ?? {};
    if (!passes) return;
    ObservationForm.#withFigures(this.#form.querySelector("#filterSelect"), (value) =>
      passes[value] ? `${passes[value].min}–${passes[value].max} nm` : "",
    );
    ObservationForm.#withFigures(this.#form.querySelector("#fpuSelect"), (value) =>
      resolutions[value] ? `λ/Δλ ${resolutions[value]}` : "",
    );
  }

  /**
   * Draw a select with Tom Select, as the GPP panel does, so its opened list can
   * show what each option gives on its right. Left as it is where Tom Select is
   * not loaded, or the select cannot be changed.
   * @param {?HTMLSelectElement} select
   * @param {function(string): string} figureOf - What an option gives.
   * @private
   */
  static #withFigures(select, figureOf) {
    if (!select || select.disabled || typeof TomSelect === "undefined") return;
    // The blank choice keeps the height of a line, as in a native select.
    const text = (data, escape) => escape(data.text) || "&nbsp;";
    const option = (data, escape) =>
      `<div class="gpp-option"><span>${text(data, escape)}</span>` +
      `<span class="gpp-option-figure">${escape(figureOf(data.value))}</span></div>`;
    const item = (data, escape) => `<div>${text(data, escape)}</div>`;
    const tomSelect = new TomSelect(select, {
      maxOptions: null,
      allowEmptyOption: true,
      controlInput: '<input type="text" autocomplete="off" size="1" readonly />',
      render: { option, item },
    });
    // The form outlines the select once it is left unanswered; the widget is
    // what shows, and what is left.
    const outline = () =>
      tomSelect.wrapper.classList.toggle(
        "border-danger",
        select.classList.contains("border-danger"),
      );
    select.addEventListener("change", outline);
    tomSelect.on("blur", () => {
      select.dataset.left = "true";
      Utils.recheckRequired(select);
      outline();
    });
    outline();
  }

  /**
   * A drawing among the fields: its label, the drawing, and a line under it.
   * @param {string} labelText
   * @param {string} colSize
   * @returns {{col: !HTMLElement, draw: !HTMLElement, note: !HTMLElement}}
   * @private
   */
  static #figure(labelText, colSize) {
    const col = Utils.createElement("div", [colSize]);
    const label = Utils.createElement("div", ["form-label", "mb-1"]);
    label.textContent = labelText;
    const draw = Utils.createElement("div");
    const note = Utils.createElement("div", ["form-text", "mt-1"]);
    col.append(label, draw, note);
    return { col, draw, note };
  }

  /**
   * Draw, under the wavelengths of a long slit observation, where the
   * spectrum falls on GMOS' three CCDs at each λ dither, between dashed lines
   * at the bounds of what the filter passes: grey where the filter blocks it,
   * and a thin line above twice the filter's cut-on, where the fainter second
   * order falls on the first. The axis marks the central λ, both axes are
   * titled, and a key over the rows names the marks drawn, all in a frame like
   * the form's fields. Redrawn as the filter, the wavelengths or the dithers
   * change.
   * @param {?Object} observation
   * @private
   */
  #showCoverage(observation) {
    const passes = this.#fieldOptions.filterWavelengths;
    const modes = observation?.observingMode ?? {};
    const site = modes.gmosNorthLongSlit ? "North" : "South";
    const grating = (modes.gmosNorthLongSlit ?? modes.gmosSouthLongSlit)?.grating;
    const span = Lookups[`gmos${site}GratingCoverage`][String(grating).split("_")[0]];
    const input = this.#form.querySelector("#centralWavelengthInput");
    const dithers = this.#form.querySelector("#wavelengthDithersInput");
    const filter = this.#form.querySelector("#filterSelect");
    const after = dithers?.closest('[class*="col-"]');
    if (!passes || !span || !input || !filter || !after) return;

    const { col, draw, note } = ObservationForm.#figure("Coverage", "col-12");
    draw.classList.add("gpp-figure-cov");
    // The rows' title, with the key at its right; under it when the line is short.
    const head = Utils.createElement("div", ["gpp-cov-head"]);
    const title = Utils.createElement("span");
    title.textContent = "λ dither (nm)";
    const legend = Utils.createElement("div", ["gpp-cov-legend"]);
    head.append(title, legend);
    const plot = Utils.createElement("div");
    draw.append(head, plot);
    after.after(col);
    // The key's swatches, in the classes of what they stand for.
    const keys = [
      ["on", '<rect class="gpp-cov-on" width="14" height="10"></rect>', "Observed"],
      ["off", '<rect class="gpp-cov-off" width="14" height="10"></rect>', "Blocked by filter"],
      [
        "second",
        '<rect class="gpp-cov-on" width="14" height="10"></rect>' +
          '<rect class="gpp-cov-second" width="14" height="3"></rect>',
        "Second order",
      ],
      ["range", '<line class="gpp-cov-range" x1="7" x2="7" y1="-1" y2="11"></line>', "Filter limits"],
    ];

    const { chip, gap } = Lookups[`gmos${site}Ccds`];
    const perPixel = span / (3 * chip + 2 * gap);
    // The three CCDs, blue to red, around a central wavelength.
    const chips = (center) => {
      const half = (chip / 2) * perPixel;
      const step = (chip + gap) * perPixel;
      return [-step, 0, step].map((shift) => [center + shift - half, center + shift + half]);
    };
    const gaps = (center) => {
      const [a, b, c] = chips(center);
      return [[a[1], b[0]], [b[1], c[0]]];
    };
    const clip = ([a, b], [c, d]) => [Math.max(a, c), Math.min(b, d)];

    const [lo, hi, left, right] = [350, 1050, 30, 6];
    // Drawn at the width it is shown at, so its text is the size of the form's.
    let width = 640;
    const x = (nm) =>
      left + ((Math.min(Math.max(nm, lo), hi) - lo) / (hi - lo)) * (width - left - right);
    // On whole pixels, so its edges stay sharp; nothing when narrower than one.
    const rect = ([a, b], y, h, paint) => {
      const [from, to] = [Math.round(x(a)), Math.round(x(b))];
      return to > from
        ? `<rect ${paint} x="${from}" y="${y}" width="${to - from}" height="${h}"></rect>`
        : "";
    };

    const render = () => {
      width = Math.round(plot.clientWidth) || width;
      const center = Number(input.value);
      const steps = ObservationForm.#numbers(dithers.value || dithers.placeholder).filter(
        Number.isFinite,
      );
      const offsets = steps.length ? steps : [0];
      const pass = passes[filter.value];
      const second = pass ? 2 * pass.min : Infinity;

      // Room over the rows, where the filter's limits start.
      const [top, height, pitch] = [14, 10, 15];
      const bottom = top + (offsets.length - 1) * pitch + height;
      const axis = bottom + 10;
      // What is drawn, for the key.
      const drawn = new Set();
      // The drawing in place, over the titled wavelength axis, and its key.
      const show = (drawing) => {
        let svg =
          drawing +
          `<line class="gpp-fig-axis" x1="${x(lo)}" x2="${x(hi)}" y1="${axis}" y2="${axis}"></line>`;
        for (let nm = 400; nm <= 1000; nm += 100) {
          svg +=
            `<line class="gpp-fig-axis" x1="${x(nm)}" x2="${x(nm)}" y1="${axis}" y2="${axis + 3}"></line>` +
            `<text class="gpp-fig-text" x="${x(nm)}" y="${axis + 14}" text-anchor="middle">${nm}</text>`;
        }
        svg +=
          `<text class="gpp-fig-text" x="${(x(lo) + x(hi)) / 2}" y="${axis + 30}" ` +
          `text-anchor="middle">Wavelength (nm)</text>`;
        plot.innerHTML =
          `<svg class="gpp-fig-svg" viewBox="0 0 ${width} ${axis + 34}" role="img" ` +
          `aria-label="Spectral coverage on the CCDs for each wavelength dither">${svg}</svg>`;
        legend.innerHTML = keys
          .filter(([key]) => drawn.has(key))
          .map(
            ([, swatch, text]) =>
              `<span class="gpp-cov-key"><svg class="gpp-cov-swatch" width="14" height="10" ` +
              `viewBox="0 0 14 10" aria-hidden="true">${swatch}</svg>${text}</span>`,
          )
          .join("");
      };
      // The bounds of what the filter passes, dashed up from the axis over the rows.
      let limits = "";
      for (const nm of pass ? [pass.min, pass.max] : []) {
        if (nm > lo && nm < hi) {
          limits +=
            `<line class="gpp-cov-range" x1="${Math.round(x(nm))}" x2="${Math.round(x(nm))}" ` +
            `y1="${top - 8}" y2="${axis}"></line>`;
          drawn.add("range");
        }
      }
      // With no central λ yet, the drawing stays, with what the filter passes.
      const empty = !input.value.trim() || !Number.isFinite(center);
      // No rows to title; it keeps its room, so the key stays at the right.
      title.classList.toggle("invisible", empty);
      if (empty) {
        show(limits);
        note.textContent = "Enter a central wavelength to preview spectral coverage.";
        return;
      }
      const reached = [];
      let svg = "";
      offsets.forEach((offset, i) => {
        const y = top + i * pitch;
        const sign = offset > 0 ? "+" : offset < 0 ? "−" : "";
        svg +=
          `<text class="gpp-fig-text" x="${left - 5}" y="${y + height - 1}" ` +
          `text-anchor="end">${sign}${Math.abs(offset)}</text>`;
        chips(center + offset).forEach((range) => {
          const lit = pass ? clip(range, [pass.min, pass.max]) : range;
          const bad = pass ? clip(range, [Math.max(pass.min, second), pass.max]) : [0, 0];
          // Grey only where the filter blocks, never under the lit part.
          const blocked = pass
            ? [clip(range, [-Infinity, pass.min]), clip(range, [pass.max, Infinity])]
            : [];
          const marks = {
            off: blocked.map((part) => rect(part, y, height, 'class="gpp-cov-off"')).join(""),
            on: rect(lit, y, height, 'class="gpp-cov-on"'),
            second: rect(bad, y, 3, 'class="gpp-cov-second"'),
          };
          for (const [key, mark] of Object.entries(marks)) {
            svg += mark;
            if (mark) drawn.add(key);
          }
          if (lit[1] > lit[0]) reached.push(lit);
        });
      });
      svg += limits;
      // The central λ, marked on the axis.
      if (center >= lo && center <= hi) {
        svg +=
          `<path class="gpp-cov-center" d="M${x(center) - 4} ${axis - 7}h8l-4 5z">` +
          `<title>Central wavelength: ${center} nm</title></path>`;
      }
      show(svg);

      // Under it, in words: the λ range (≈, as the dispersion is taken as constant),
      // the gaps, the second order.
      const parts = [];
      if (reached.length) {
        const from = Math.max(lo, Math.min(...reached.map((r) => r[0])));
        const to = Math.min(hi, Math.max(...reached.map((r) => r[1])));
        parts.push(`Observed: ≈${Math.round(from)}–${Math.round(to)} nm`);
      } else {
        parts.push("No spectral coverage within the filter passband");
      }
      const covered = ([a, b], except) =>
        offsets.some((s, j) => j !== except && chips(center + s).some(([c, d]) => c <= a && d >= b));
      const filled =
        offsets.length > 1 && offsets.every((s, i) => gaps(center + s).every((g) => covered(g, i)));
      parts.push(filled ? "CCD gaps covered" : "Uncovered CCD gaps remain");
      const reach = Math.max(...chips(center + Math.max(...offsets)).map((r) => r[1]));
      if (pass && second < Math.min(reach, pass.max)) parts.push(`Second order above ${second} nm`);
      note.textContent = parts.join(" · ");
    };
    this.#form.addEventListener("input", render);
    this.#form.addEventListener("change", render);
    // Drawn again once it has a width: on reaching the page, or as it resizes.
    if (window.ResizeObserver) {
      // In the next frame: drawing changes its height, which the observer sees.
      new ResizeObserver(() =>
        requestAnimationFrame(() => {
          if (Math.round(plot.clientWidth) !== width) render();
        }),
      ).observe(plot);
    }
    render();
  }

  /**
   * Draw, beside the position angle of a long slit or imaging observation, the
   * sky over the target's image: north up and east left, turned by the angle.
   * Long slit shows its slit, as wide as the FPU, with a ring where the target
   * falls at each spatial offset. Imaging shows its square field with the gaps
   * between the CCDs, and its science offsets. Redrawn as any of them changes.
   * @param {?Object} observation
   * @private
   */
  #showSkyView(observation) {
    const modes = observation?.observingMode ?? {};
    const config = modes.gmosNorthLongSlit ?? modes.gmosSouthLongSlit;
    const ccds = modes.gmosNorthImaging
      ? Lookups.gmosNorthCcds
      : modes.gmosSouthImaging
        ? Lookups.gmosSouthCcds
        : null;
    const editor = config ? this.#spatialOffsetsEditor : ccds && this.#offsetVariantEditor;
    const angle = this.#form.querySelector("#posAngleConstraintAngleInput");
    // The position angle editor: its mode and angle, in a row of their own.
    const row = angle?.closest(".row");
    const holder = row?.parentElement?.parentElement;
    if (!editor || !holder) return;

    // The mode above the angle on the left, the sky beside them.
    [...row.children].forEach((col) => col.classList.replace("col-md-6", "col-12"));
    angle.closest(".col-12")?.querySelector(".form-label")?.classList.add("d-none");
    holder.classList.replace("mt-3", "col-lg-6");
    // The pair on a line of their own, whatever fields come before.
    const pair = Utils.createElement("div", ["col-12"]);
    const pairRow = Utils.createElement("div", ["row", "g-3"]);
    const { col, draw, note } = ObservationForm.#figure("On the sky", "col-lg-6");
    // Centred in the column, the label and the note on the image's edges.
    [...col.children].forEach((part) => part.classList.add("gpp-sky-part"));
    draw.classList.add("gpp-figure-sky");
    holder.replaceWith(pair);
    pairRow.append(holder, col);
    pair.append(pairRow);

    // The target's image. Until it loads, or if it cannot, the slit is drawn on
    // a plain background.
    const photo = Utils.createElement("img", ["gpp-sky-photo"]);
    photo.alt = "";
    photo.hidden = true;
    const showPhoto = (shown) => {
      photo.hidden = !shown;
      draw.classList.toggle("gpp-sky-on-photo", shown);
    };
    photo.addEventListener("load", () => showPhoto(true));
    photo.addEventListener("error", () => showPhoto(false));
    const overlay = Utils.createElement("div");
    draw.append(photo, overlay);

    const fpu = this.#form.querySelector("#fpuSelect");
    // "LONG_SLIT_0_50" is 0.5″ wide; with no slit chosen yet, 1″.
    const widthOf = (value) =>
      Number(String(value ?? "").replace(/^LONG_SLIT_/, "").replace("_", ".")) || 1;

    // Drawn at the size it is shown at, so its lines and text keep their size.
    let size = 200;
    const render = () => {
      size = Math.round(draw.clientWidth) || size;
      const values = editor.getValues();
      const offsets = !config
        ? []
        : values.toSky
          ? values.toSky.map(({ offset }) => [offset.p.arcseconds, offset.q.arcseconds])
          : values.alongSlit.map(({ q }) => [0, q.arcseconds]);
      const c = size / 2;
      // The slit's field fits the offsets closely, so the target keeps its size;
      // imaging's holds its whole square, turned to any angle.
      const reach = config
        ? Math.max(0, ...offsets.flat().map(Math.abs))
        : (Lookups.gmosImagingFieldSize / 2) * Math.SQRT2;
      const scale = (c - 16) / Math.max(10, reach * 1.05 + 1);
      // Average parallactic and unbounded leave the angle to when it is observed.
      const known = !angle.closest(".d-none");
      const pa = known ? Number(angle.value) || 0 : 0;
      const bar = [1, 2, 5, 10, 20, 30, 60].find((s) => s * scale >= 28) ?? 60;
      const shapes = config
        ? ObservationForm.#slitShapes(
            Math.max(2, widthOf(fpu?.value || config.fpu) * scale),
            offsets,
            { c, scale, size, known },
          )
        : ObservationForm.#imagingShapes(values, ccds, { c, scale, known });
      overlay.innerHTML =
        `<svg class="gpp-fig-svg" viewBox="0 0 ${size} ${size}" role="img" aria-label="${config ? "The slit" : "The field of view"} on the sky">` +
        `<g transform="rotate(${-pa} ${c} ${c})">${shapes}</g>` +
        `<path class="gpp-fig-axis" d="M${size - 20} ${size - 14}v-22M${size - 20} ${size - 14}h-22"></path>` +
        `<text class="gpp-fig-text" x="${size - 20}" y="${size - 40}" text-anchor="middle">N</text>` +
        `<text class="gpp-fig-text" x="${size - 46}" y="${size - 10}" text-anchor="end">E</text>` +
        `<path class="gpp-fig-bar" d="M12 ${size - 14}h${bar * scale}"></path>` +
        `<text class="gpp-fig-text" x="12" y="${size - 19}">${bar}″</text></svg>`;
      note.textContent = known ? "" : "The angle is set when observing.";

      const src = this.#skyImage(size / scale / 3600, 2 * size);
      if (!src) {
        photo.removeAttribute("src");
        showPhoto(false);
      } else if (photo.getAttribute("src") !== src) {
        photo.src = src;
      }
    };
    this.#form.addEventListener("input", render);
    this.#form.addEventListener("change", render);
    // Adding or removing an offset, or turning its guiding, changes no field.
    this.#form.addEventListener("click", () => setTimeout(render));
    // Drawn again once it has a size: on reaching the page, or as it resizes.
    if (window.ResizeObserver) {
      // In the next frame: drawing changes its height, which the observer sees.
      new ResizeObserver(() =>
        requestAnimationFrame(() => {
          if (Math.round(draw.clientWidth) !== size) render();
        }),
      ).observe(draw);
    }
    render();
  }

  /**
   * The slit and a ring at each of its offsets, in the instrument's frame.
   * @param {number} slit - The slit's width, in pixels.
   * @param {!Array<!Array<number>>} offsets - Each `[p, q]`, in arcseconds.
   * @param {{c: number, scale: number, size: number, known: boolean}} view -
   *     The centre, pixels per arcsecond, size and whether the angle is known.
   * @returns {string} SVG.
   * @private
   */
  static #slitShapes(slit, offsets, { c, scale, size, known }) {
    const rings = offsets
      .map(([p, q]) => `<circle class="gpp-sky-dot" cx="${c + p * scale}" cy="${c - q * scale}" r="3.5"></circle>`)
      .join("");
    return `<rect class="gpp-sky-slit${known ? "" : " gpp-sky-free"}" x="${c - slit / 2}" y="${-size}" width="${slit}" height="${3 * size}"></rect>${rings}`;
  }

  /**
   * The imaging field with the gaps between its CCDs, and the science offsets
   * of its variant: a dot at each, a circle for a spiral or random size, a
   * rectangle for a uniform grid. The sky offsets are not drawn.
   * @param {!Object} values - The offset variant editor's values, its
   *     generators as GPP's enums.
   * @param {{chip: number, gap: number, pixelScale: number}} ccds
   * @param {{c: number, scale: number, known: boolean}} view - The centre, pixels
   *     per arcsecond and whether the angle is known.
   * @returns {string} SVG.
   * @private
   */
  static #imagingShapes(values, ccds, { c, scale, known }) {
    const field = Lookups.gmosImagingFieldSize;
    const half = field / 2;
    const gap = ccds.gap * ccds.pixelScale;
    const edge = (ccds.chip * ccds.pixelScale) / 2;
    const x = (p) => c + p * scale;
    const y = (q) => c - q * scale;
    // At least 2 px, or a gap of a few arcseconds is lost at this scale.
    const width = Math.max(2, gap * scale);
    // The gaps run along q, either side of the middle CCD.
    const gaps = [-edge - gap, edge]
      .map((p) => `<rect class="gpp-sky-gap${known ? "" : " gpp-sky-free"}" x="${x(p + gap / 2) - width / 2}" y="${y(half)}" width="${width}" height="${field * scale}"></rect>`)
      .join("");
    const dot = (p, q) => `<circle class="gpp-sky-dot" cx="${x(p)}" cy="${y(q)}" r="3.5"></circle>`;
    const arcsec = (offset) => [offset?.p?.arcseconds, offset?.q?.arcseconds];
    const finite = (...numbers) => numbers.every((n) => Number.isFinite(n));
    // The base dot stands in when no offset is complete yet.
    const dots = (list) => {
      const done = list.map(arcsec).filter(([p, q]) => finite(p, q));
      return done.length ? done.map(([p, q]) => dot(p, q)).join("") : dot(0, 0);
    };
    let marks = dot(0, 0);
    if (values.preImagingOffsets) {
      marks = dots(values.preImagingOffsets);
    } else if (values.offsets === "ENUMERATED") {
      marks = dots((values.explicitOffsets ?? []).map(({ offset }) => offset));
    } else if (values.offsets === "UNIFORM") {
      const [a, b] = [
        [values.uniformCornerAP, values.uniformCornerAQ],
        [values.uniformCornerBP, values.uniformCornerBQ],
      ];
      marks =
        `<rect class="gpp-fig-axis" x="${x(Math.min(a[0], b[0]))}" y="${y(Math.max(a[1], b[1]))}" ` +
        `width="${Math.abs(a[0] - b[0]) * scale}" height="${Math.abs(a[1] - b[1]) * scale}"></rect>`;
    } else {
      const radius =
        values.offsets === "SPIRAL"
          ? values.spiralSize
          : values.offsets === "RANDOM"
            ? values.randomSize
            : 0;
      if (radius > 0) {
        marks += `<circle class="gpp-fig-axis" cx="${c}" cy="${c}" r="${radius * scale}"></circle>`;
      }
    }
    return `<rect class="gpp-fig-axis gpp-sky-field" x="${x(-half)}" y="${y(half)}" width="${field * scale}" height="${field * scale}"></rect>${gaps}${marks}`;
  }

  /**
   * The image of the sky around the observation's target, from CDS hips2fits:
   * north up, east left. DSS2, as Aladin shows on the target's page; sharper
   * surveys, such as PanSTARRS, blot out the core of a bright star.
   * @param {number} fieldDegrees - How much of the sky it spans, either way.
   * @param {number} pixels - Its width and height.
   * @returns {?string} Its URL, or null without the target's coordinates.
   * @private
   */
  #skyImage(fieldDegrees, pixels) {
    // The form's RA and Dec, or the selected target's when it does not show them.
    const coordinate = (id, key) =>
      ObservationForm.#sexagesimal(
        this.#form.querySelector(`#${id}Input`)?.value || this.#target?.[key],
      );
    const ra = coordinate("rightAscension", "ra") * 15;
    const dec = coordinate("declination", "dec");
    if (!Number.isFinite(ra) || !Number.isFinite(dec)) return null;
    const query = new URLSearchParams({
      hips: "CDS/P/DSS2/color",
      width: pixels,
      height: pixels,
      projection: "TAN",
      fov: fieldDegrees.toFixed(5),
      ra: ra.toFixed(6),
      dec: dec.toFixed(6),
      format: "jpg",
    });
    return `https://alasky.cds.unistra.fr/hips-image-services/hips2fits?${query}`;
  }

  /**
   * A sexagesimal "hh:mm:ss.s" or "±dd:mm:ss.s" as hours or degrees.
   * @param {?string} text
   * @returns {number} NaN when it is not one.
   * @private
   */
  static #sexagesimal(text) {
    const match = String(text ?? "")
      .trim()
      .match(/^([+-]?)(\d+)[:\s]+(\d+)[:\s]+(\d+(?:\.\d*)?)$/);
    if (!match) return NaN;
    const [, sign, units, minutes, seconds] = match;
    const value = Number(units) + Number(minutes) / 60 + Number(seconds) / 3600;
    return sign === "-" ? -value : value;
  }

  /**
   * Open the sections still holding something to answer.
   *
   * Only while the form is being drawn, and before it reaches the page: a
   * section closed afterwards stays closed, however much is left inside it.
   * @private
   */
  #openIncompleteSections() {
    const empty = [...this.#form.querySelectorAll('[aria-required="true"]')].filter(
      (control) => !control.disabled && !String(control.value ?? "").trim(),
    );
    this.#openSectionsWith(empty);
  }

  /**
   * Open the sections holding any of these controls.
   * @param {!Array<HTMLElement>} controls
   * @private
   */
  #openSectionsWith(controls) {
    this.#sections.forEach(({ body, setExpanded }) => {
      if (!controls.some((control) => body.contains(control))) return;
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
    this.#missingChoices = [];
    this.#brightnessesEditor = null;
    this.#brightnessesRead = null;
    this.#imagingExposureEditor = null;
    this.#imagingExposuresRead = null;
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

      // Fields whose choices GPP decides, such as the FPUs that go with the
      // grating. Without them the field keeps its value, read-only, rather than
      // offer choices GPP may refuse, and the form says so.
      let options = meta.options ?? [];
      let readOnly = meta.readOnly;
      if (meta.optionsFrom) {
        options = this.#fieldOptions[meta.optionsFrom] ?? [];
        if (!options.length) {
          if (!this.#readOnly && !this.#appliesToMode(readOnly)) {
            this.#missingChoices.push(meta.labelText);
          }
          readOnly = "both";
        }
      }
      if (meta.emptyOption && !options.some((option) => option.value === "")) {
        options = [{ value: "", labelText: meta.emptyOption }, ...options];
      }
      if (meta.id === "workflowState") {
        options = ObservationForm.#allowedStates(options, observation?.workflow);
      }

      const labels = meta.labels ?? Lookups[meta.optionsFrom];
      currentSectionBody.append(
        this.#createFormField({ ...meta, value, options, readOnly, labels }),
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
   * @param {Object<string, string>=} field.labels - Label by value, for a stored
   *     value the options do not carry.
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
    labels = undefined,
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
        items.unshift({
          value,
          labelText: labels?.[value] ?? Formatters.titleCaseFromUnderscore(String(value)),
        });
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
    // The value as read, to tell on saving whether the user changed it.
    if (["workflowStateSelect", "filterSelect", "fpuSelect"].includes(elementId)) {
      control.dataset.read = value ?? "";
    }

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

    // The filter and the FPU likewise, in either form: an existing observation
    // keeps its own, and a new one has no filter until one is chosen.
    for (const id of ["filterSelect", "fpuSelect"]) {
      const control = this.#form.querySelector(`#${id}`);
      if (control && control.value === control.dataset.read) formData.delete(id);
    }

    // The brightnesses likewise: sent, they replace GPP's, with the errors
    // GOATS does not read.
    if (
      this.#brightnessesEditor &&
      JSON.stringify(this.#brightnessesEditor.getValues()) === this.#brightnessesRead
    ) {
      for (const key of [...formData.keys()]) {
        if (key.startsWith("brightness")) formData.delete(key);
      }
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
      ObservationForm.#numbers(dithers.value).join() ===
        ObservationForm.#numbers(dithers.dataset.read).join()
    ) {
      formData.delete("wavelengthDithersInput");
    }

    // Imaging: each filter with its effective exposure, together as JSON. An
    // existing observation sends them only once changed, so GPP keeps them
    // otherwise; a new one always does, as they make its filters.
    if (this.#imagingExposureEditor) {
      const exposures = JSON.stringify(this.#imagingExposureEditor.getFilterFields());
      if (this.#mode === "too" || exposures !== this.#imagingExposuresRead) {
        formData.append("imagingFilters", exposures);
      }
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
   * The numbers of a comma-separated list, the same however they are typed
   * ("0, 8" and "0.0, 8.0"); what is not a number is NaN.
   * @param {?string} text
   * @returns {!Array<number>}
   * @private
   */
  static #numbers(text) {
    return String(text ?? "")
      .split(",")
      .map((part) => part.trim())
      .filter(Boolean)
      .map(Number);
  }
}
