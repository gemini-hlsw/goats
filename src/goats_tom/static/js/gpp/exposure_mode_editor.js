/**
 * Class representing an Exposure Mode editor.
 * - For IMAGING mode: one general exposure for every filter, or, once asked, one
 *   per filter on tabs, each with its own exposure mode.
 * - For LONG_SLIT mode: handles a single exposure mode without filters.
 */
class ExposureModeEditor {
  #container;
  #readOnly;
  #idPrefix;
  #filterLabels;
  #mode; // "imaging" or "longSlit"
  #exposures; // Array of {filter, select, inputs} for imaging, or single object for longSlit
  #general = null; // Imaging: the exposure every filter takes unless they differ.
  #checked = false; // Imaging: whether each filter has its own exposure.
  #openIndex = 0; // Imaging: the filter whose tab is open.
  #allTab = null;
  #tabs = [];

  /**
   * Create an ExposureModeEditor.
   * @param {HTMLElement} parentElement - The parent container element.
   * @param {Object} options - Editor options.
   * @param {string} [options.mode="imaging"] - "imaging" or "longSlit".
   * @param {Array|Object} [options.data=null] - Initial data (array for imaging, object for longSlit).
   * @param {boolean} [options.readOnly=false] - Whether the fields should be read-only.
   * @param {string} [options.idPrefix="exposure"] - ID prefix for elements.
   * @param {Object} [options.filterLabels={}] - Display name by GPP filter value.
   */
  constructor(
    parentElement,
    { mode = "imaging", data = null, readOnly = false, idPrefix = "exposure", filterLabels = {} } = {}
  ) {
    if (!(parentElement instanceof HTMLElement)) {
      throw new Error(
        "ExposureModeEditor expects an HTMLElement as the parent."
      );
    }

    this.#readOnly = readOnly;
    this.#idPrefix = idPrefix;
    this.#filterLabels = filterLabels ?? {};
    this.#mode = mode.toLowerCase();
    this.#container = Utils.createElement("div", ["d-flex", "flex-column"]);
    parentElement.appendChild(this.#container);

    if (this.#mode === "imaging") {
      this.#exposures = this.#parseImagingData(data);
    } else {
      this.#exposures = this.#parseLongSlitData(data);
    }

    this.#render();
  }

  /**
   * Parse imaging data (array of {filter, exposureTimeMode}).
   * @private
   * @param {Array} data
   * @returns {Array}
   */
  #parseImagingData(data) {
    if (!Array.isArray(data)) return [];

    return data.map((item) => {
      const filter = item.filter ?? "";
      const exposureTimeMode = item.exposureTimeMode ?? {};
      const mode = exposureTimeMode?.signalToNoise != null
        ? Lookups.exposureTimeMode.SIGNAL_TO_NOISE
        : Lookups.exposureTimeMode.TIME_AND_COUNT;

      return {
        filter,
        exposureTimeMode,
        mode,
        select: null,
        inputs: {},
      };
    });
  }

  /**
   * Parse long-slit data (single {exposureTimeMode} object).
   * @private
   * @param {Object} data
   * @returns {Object}
   */
  #parseLongSlitData(data) {
    if (!data || typeof data !== "object") {
      data = { exposureTimeMode: {} };
    }

    let exposureTimeMode;

    if (data.exposureTimeMode !== undefined) {
      exposureTimeMode = data.exposureTimeMode;
    } else if (data.signalToNoise !== undefined || data.timeAndCount !== undefined) {
      exposureTimeMode = data;
    } else {
      exposureTimeMode = {};
    }

    const mode = exposureTimeMode?.signalToNoise != null
      ? Lookups.exposureTimeMode.SIGNAL_TO_NOISE
      : Lookups.exposureTimeMode.TIME_AND_COUNT;

    return {
      exposureTimeMode,
      mode,
      select: null,
      inputs: {},
    };
  }

  /**
   * Render the editor based on mode.
   * @private
   */
  #render() {
    this.#container.innerHTML = "";

    if (this.#mode === "imaging") {
      this.#renderImaging();
    } else {
      this.#renderLongSlit();
    }
  }

  /**
   * Render IMAGING mode: the tab line with its checkbox, the general exposure and
   * a panel per filter.
   * @private
   */
  #renderImaging() {
    if (this.#exposures.length === 0) return;

    const first = this.#exposures[0];
    this.#general = {
      exposureTimeMode: first.exposureTimeMode,
      mode: first.mode,
      select: null,
      inputs: {},
    };
    const several = this.#exposures.length > 1;
    const signature = (exposure) =>
      JSON.stringify(this.#getExposureTimeMode(exposure));

    // Panels first, so the exposures they build can be compared.
    const panels = Utils.createElement("div");
    panels.append(this.#buildExposurePanel(this.#general, "general"));
    this.#exposures.forEach((exposure, index) => {
      panels.append(this.#buildExposurePanel(exposure, String(index)));
    });
    this.#checked =
      several &&
      this.#exposures.some((exposure) => signature(exposure) !== signature(first));
    // Exposures that differ are the observation's own, so none follows the general.
    this.#exposures.forEach((exposure) => (exposure.touched = this.#checked));

    const names = this.#exposures.map((exposure, index) => this.#filterName(exposure, index));

    // One tab with every name while the filters share the exposure, one per
    // filter once each has its own.
    const tabLine = Utils.createElement("div", [
      "d-flex",
      "align-items-end",
      "justify-content-between",
      "border-bottom",
    ]);
    const strip = Utils.createElement("ul", ["nav", "nav-tabs", "border-bottom-0", "gpp-filter-tabs"]);
    const addTab = (text, onClick) => {
      const item = Utils.createElement("li", "nav-item");
      const tab = Utils.createElement("button", "nav-link");
      tab.type = "button";
      tab.textContent = text;
      tab.addEventListener("click", onClick);
      item.append(tab);
      strip.append(item);
      return tab;
    };
    this.#allTab = addTab(names.join(Formatters.FILTER_SEPARATOR), () => {});
    this.#allTab.classList.add("active");
    this.#tabs = several
      ? names.map((name, index) =>
          addTab(name, () => {
            this.#openIndex = index;
            this.#refresh();
          })
        )
      : [];
    tabLine.append(strip);
    if (several) tabLine.append(this.#buildCheckbox());

    const pane = Utils.createElement("div", "pt-3");
    pane.append(panels);
    this.#container.append(tabLine, pane);
    this.#refresh();
  }

  /**
   * The short name of a filter.
   * @private
   * @param {Object} exposure
   * @param {number} index
   * @returns {string}
   */
  #filterName(exposure, index) {
    return exposure.filter
      ? Formatters.filterName(exposure.filter, this.#filterLabels)
      : `Filter ${index + 1}`;
  }

  /**
   * Build the "Different exposure per filter" checkbox.
   * @private
   * @returns {HTMLElement}
   */
  #buildCheckbox() {
    const wrapper = Utils.createElement("div", ["form-check", "mb-2"]);
    const id = `${this.#idPrefix}-different`;
    const checkbox = Utils.createElement("input", "form-check-input");
    checkbox.type = "checkbox";
    checkbox.id = id;
    checkbox.checked = this.#checked;
    checkbox.disabled = this.#readOnly;
    const label = Utils.createElement("label", "form-check-label");
    label.htmlFor = id;
    label.textContent = "Different exposure per filter";
    checkbox.addEventListener("change", () => {
      this.#checked = checkbox.checked;
      if (this.#checked) this.#seedUntouched();
      this.#refresh();
    });
    wrapper.append(checkbox, label);
    return wrapper;
  }

  /**
   * Give the filters the user has not edited the general exposure.
   * @private
   */
  #seedUntouched() {
    this.#exposures.forEach((exposure) => {
      if (exposure.touched) return;
      exposure.select.value = this.#general.select.value;
      Object.keys(this.#general.inputs).forEach((key) => {
        exposure.inputs[key].querySelector("input").value =
          this.#general.inputs[key].querySelector("input").value;
      });
      this.#updateVisibility(exposure);
      exposure.select
        .closest("[data-exposure]")
        .querySelectorAll("input")
        .forEach((input) => input.getAttribute("aria-required") && Utils.recheckRequired(input));
    });
  }

  /**
   * Show what the checkbox and the open tab ask for, the rest kept out of sight.
   * @private
   */
  #refresh() {
    const several = this.#exposures.length > 1;
    const showFilters = several && this.#checked;
    this.#container.querySelectorAll("[data-exposure]").forEach((panel) => {
      const key = panel.dataset.exposure;
      const show = key === "general" ? !showFilters : showFilters && key === String(this.#openIndex);
      panel.classList.toggle("d-none", !show);
    });
    this.#allTab.closest("li").classList.toggle("d-none", showFilters);
    this.#tabs.forEach((tab) => tab.closest("li").classList.toggle("d-none", !showFilters));
    this.#tabs.forEach((tab, index) =>
      tab.classList.toggle("active", index === this.#openIndex)
    );
  }

  /**
   * Build the panel of one exposure: its mode and its numbers. Its fields carry
   * no name, as the form sends every filter's exposure together.
   * @private
   * @param {Object} exposure
   * @param {string} key - "general" or the filter's index.
   * @returns {HTMLElement}
   */
  #buildExposurePanel(exposure, key) {
    const panel = Utils.createElement("div");
    panel.dataset.exposure = key;

    // Mode selector
    exposure.select = this.#createSelect(
      `${this.#idPrefix}-select-${key}`,
      exposure.mode,
      () => this.#updateVisibility(exposure)
    );
    const selectCol = Utils.createElement("div", "col-12");
    selectCol.append(
      this.#createLabel("Exposure Mode", `${this.#idPrefix}-select-${key}`),
      exposure.select
    );
    const selectRow = Utils.createElement("div", ["row", "g-3", "mb-3"]);
    selectRow.append(selectCol);
    panel.append(selectRow);

    // Input fields
    exposure.inputs = this.#buildInputs(`${this.#idPrefix}-${key}`, exposure.exposureTimeMode);
    panel.append(this.#buildFieldsRow(exposure.inputs, exposure.mode));
    panel.querySelectorAll("[name]").forEach((field) => {
      field.dataset.field = field.name;
      field.removeAttribute("name");
    });
    // A filter edited by the user stops following the general exposure.
    if (!this.#readOnly && key !== "general") {
      ["input", "change"].forEach((type) =>
        panel.addEventListener(type, () => (exposure.touched = true))
      );
    }
    return panel;
  }

  /**
   * Render LONG_SLIT mode (single exposure mode).
   * @private
   */
  #renderLongSlit() {
    const exposure = this.#exposures;

    // Mode selector
    exposure.select = this.#createSelect(
      `${this.#idPrefix}-select`,
      exposure.mode,
      () => this.#updateVisibility(exposure)
    );
    const selectCol = Utils.createElement("div", "col-12");
    selectCol.append(
      this.#createLabel("Exposure Mode", `${this.#idPrefix}-select`),
      exposure.select
    );
    const selectRow = Utils.createElement("div", ["row", "g-3", "mb-3"]);
    selectRow.append(selectCol);
    this.#container.append(selectRow);

    // Input fields
    exposure.inputs = this.#buildInputs(
      this.#idPrefix,
      exposure.exposureTimeMode
    );
    this.#populateInputs(exposure.inputs, exposure.mode);
    this.#container.append(this.#buildFieldsRow(exposure.inputs, exposure.mode));
  }

  /**
   * Create the mode dropdown select.
   * @private
   * @param {string} id
   * @param {string} value
   * @param {Function} onChange
   * @returns {HTMLSelectElement}
   */
  #createSelect(id, value, onChange) {
    const select = Utils.createElement("select", "form-select");
    select.id = id;
    select.name = "exposureModeSelect";
    Object.values(Lookups.exposureTimeMode).forEach((opt) => {
      const o = Utils.createElement("option");
      o.value = opt;
      o.textContent = opt;
      if (opt === value) o.selected = true;
      select.append(o);
    });
    select.disabled = this.#readOnly;
    select.addEventListener("change", onChange);
    return select;
  }

  /**
   * Build input elements for a single exposure.
   * @private
   * @param {string} idPrefix
   * @param {Object} exposureTimeMode
   * @returns {Object}
   */
  #buildInputs(idPrefix, exposureTimeMode) {
    const inputs = {};

    const snValue = exposureTimeMode?.signalToNoise?.value ?? "";
    const snWavelength = exposureTimeMode?.signalToNoise?.at?.nanometers ?? "";

    const timeSeconds = exposureTimeMode?.timeAndCount?.time?.seconds ?? "";
    const count = exposureTimeMode?.timeAndCount?.count ?? "";
    const tcWavelength = exposureTimeMode?.timeAndCount?.at?.nanometers ?? "";

    // Signal / Noise inputs
    inputs.snInput = this.#createNumberInput(
      "Signal / Noise",
      `${idPrefix}-sn`,
      "snInput",
      snValue
    );
    inputs.snWavelengthInput = this.#createNumberInput(
      "λ for S/N",
      `${idPrefix}-sn-wl`,
      "snWavelengthInput",
      snWavelength,
      "nm"
    );

    // Time & Count inputs
    inputs.timeInput = this.#createNumberInput(
      "Exposure Time",
      `${idPrefix}-time`,
      "exposureTimeInput",
      timeSeconds,
      "s"
    );
    inputs.countInput = this.#createNumberInput(
      "Number of Exposures",
      `${idPrefix}-count`,
      "numExposuresInput",
      count,
      "#"
    );
    inputs.tcWavelengthInput = this.#createNumberInput(
      "λ for S/N",
      `${idPrefix}-tc-wl`,
      "countWavelengthInput",
      tcWavelength,
      "nm"
    );

    return inputs;
  }

  /**
   * Populate inputs into a wrapper row and toggle visibility.
   * @private
   * @param {Object} inputs
   * @param {string} mode
   * @returns {HTMLElement}
   */
  #buildFieldsRow(inputs, mode) {
    const row = Utils.createElement("div", ["row", "g-3"]);
    const isSN = mode === Lookups.exposureTimeMode.SIGNAL_TO_NOISE;

    row.append(inputs.snInput);
    row.append(inputs.snWavelengthInput);
    row.append(inputs.timeInput);
    row.append(inputs.countInput);
    row.append(inputs.tcWavelengthInput);

    // Toggle visibility
    this.#toggleField(inputs.snInput, isSN);
    this.#toggleField(inputs.snWavelengthInput, isSN);
    this.#toggleField(inputs.timeInput, !isSN);
    this.#toggleField(inputs.countInput, !isSN);
    this.#toggleField(inputs.tcWavelengthInput, !isSN);

    return row;
  }

  /**
   * Populate input values from exposure data.
   * @private
   * @param {Object} inputs
   * @param {string} mode
   */
  #populateInputs(inputs, mode) {
    // Values are already set in #createNumberInput
  }

  /**
   * Create a labeled number input group.
   * @param {string} label - Label text.
   * @param {string} id - Input ID.
   * @param {string|number} value - Initial value.
   * @param {string} [suffix=""] - Optional suffix text.
   * @returns {HTMLDivElement}
   * @private
   */
  #createNumberInput(label, id, name, value, suffix = "") {
    const col = Utils.createElement("div", "col-md-6");
    const labelEl = this.#createLabel(label, id);
    const input = Utils.createElement("input", "form-control");
    input.id = id;
    input.name = name;
    input.type = "number";
    input.value = value;
    if (this.#readOnly) input.disabled = true;

    const group = suffix ? this.#wrapWithInputGroup(input, suffix) : input;
    col.append(labelEl, group);
    return col;
  }

  /**
   * Wrap an input in an input group with suffix.
   * @param {HTMLInputElement} input - Input element.
   * @param {string} suffixText - Suffix to display.
   * @returns {HTMLDivElement}
   * @private
   */
  #wrapWithInputGroup(input, suffixText) {
    const group = Utils.createElement("div", "input-group");
    const suffix = Utils.createElement("span", "input-group-text");
    suffix.textContent = suffixText;
    group.append(input, suffix);
    return group;
  }

  /**
   * Create a label element.
   * @param {string} text - Label content.
   * @param {string} htmlFor - Input ID.
   * @returns {HTMLLabelElement}
   * @private
   */
  #createLabel(text, htmlFor) {
    const label = Utils.createElement("label", ["form-label", "mb-1"]);
    label.textContent = text;
    label.htmlFor = htmlFor;
    return label;
  }

  /**
   * Toggle a column's display using Bootstrap `d-none`.
   * @param {HTMLElement} col - Column element.
   * @param {boolean} show - Whether to show or hide it.
   * @private
   */
  #toggleField(col, show) {
    col.classList.toggle("d-none", !show);

    // Both modes keep their inputs in the DOM, so only the ones on show are
    // asked for: the chosen mode needs all of its numbers.
    const input = col.querySelector("input");
    if (!input || this.#readOnly) return;
    if (show) {
      Utils.markRequired(input);
    } else {
      Utils.clearRequired(input);
    }
  }

  /**
   * Update field visibility based on selected mode.
   * @private
   * @param {Object} exposure - The exposure whose mode changed.
   */
  #updateVisibility(exposure) {
    const isSN = exposure.select.value === Lookups.exposureTimeMode.SIGNAL_TO_NOISE;
    const inputs = exposure.inputs;

    this.#toggleField(inputs.snInput, isSN);
    this.#toggleField(inputs.snWavelengthInput, isSN);
    this.#toggleField(inputs.timeInput, !isSN);
    this.#toggleField(inputs.countInput, !isSN);
    this.#toggleField(inputs.tcWavelengthInput, !isSN);
  }

  /**
   * Get current values from the editor.
   * @returns {Array|Object}
   */
  getValues() {
    if (this.#mode === "imaging") {
      return this.#exposures.map((exposure) => ({
        filter: exposure.filter,
        exposureTimeMode: this.#getExposureTimeMode(this.#effective(exposure)),
      }));
    } else {
      return {
        exposureTimeMode: this.#getExposureTimeMode(this.#exposures),
      };
    }
  }

  /**
   * The exposure a filter takes: its own once each has one, else the general.
   * @private
   * @param {Object} exposure
   * @returns {Object}
   */
  #effective(exposure) {
    return this.#checked && this.#exposures.length > 1 ? exposure : this.#general;
  }

  /**
   * Each filter of an imaging observation with its effective exposure, as the
   * form names the fields of one: what the form sends for imaging.
   * @returns {Array<Object<string, string>>}
   */
  getFilterFields() {
    if (this.#mode !== "imaging") return [];
    return this.#exposures.map((exposure) => {
      const fields = { filter: exposure.filter };
      this.#effective(exposure)
        .select.closest("[data-exposure]")
        .querySelectorAll("[data-field]")
        .forEach((field) => (fields[field.dataset.field] = field.value));
      return fields;
    });
  }

  /**
   * Bring an incomplete filter on screen: a required check skips what is out of
   * sight, so one left empty off screen would go unnoticed. The open one is kept
   * if it is incomplete.
   */
  showIncompleteFilter() {
    if (this.#mode !== "imaging" || this.#readOnly || !this.#checked) return;
    if (this.#exposures.length < 2) return;
    const incomplete = (exposure) =>
      [...exposure.select.closest("[data-exposure]").querySelectorAll('[aria-required="true"]')].some(
        (input) => !input.value.trim()
      );
    if (incomplete(this.#exposures[this.#openIndex])) return;
    const index = this.#exposures.findIndex(incomplete);
    if (index < 0) return;
    this.#openIndex = index;
    this.#refresh();
  }

  /**
   * Extract exposureTimeMode from exposure inputs.
   * @private
   * @param {Object} exposure
   * @returns {Object}
   */
  #getExposureTimeMode(exposure) {
    const mode = exposure.select.value;
    const inputs = exposure.inputs;

    if (mode === Lookups.exposureTimeMode.SIGNAL_TO_NOISE) {
      const sn = parseFloat(inputs.snInput.querySelector("input").value);
      const wavelength = parseFloat(
        inputs.snWavelengthInput.querySelector("input").value
      );
      return {
        signalToNoise: isNaN(sn)
          ? null
          : { value: sn, at: isNaN(wavelength) ? null : { nanometers: wavelength } },
        timeAndCount: null,
      };
    }

    const time = parseFloat(inputs.timeInput.querySelector("input").value);
    const count = parseInt(inputs.countInput.querySelector("input").value);
    const wavelength = parseFloat(
      inputs.tcWavelengthInput.querySelector("input").value
    );
    return {
      signalToNoise: null,
      timeAndCount: {
        time: isNaN(time) ? null : { seconds: time },
        count: isNaN(count) ? null : count,
        at: isNaN(wavelength) ? null : { nanometers: wavelength },
      },
    };
  }

  /**
   * Enable or disable all inputs.
   * @param {boolean} flag
   */
  setReadOnly(flag) {
    this.#readOnly = flag;
    const selects = this.#container.querySelectorAll("select");
    const inputs = this.#container.querySelectorAll("input");
    selects.forEach((s) => (s.disabled = flag));
    inputs.forEach((i) => (i.disabled = flag));
  }
}
