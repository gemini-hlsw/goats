const { JSDOM } = require("jsdom");
const { js_dir } = require("./testConfig.js");
const fs = require("fs");
const path = require("path");

/** The scripts the observation form template loads, in its order. */
const SCRIPTS = [
  "../tom-select/tom-select.base.js",
  "utils.js",
  "gpp/lookups.js",
  "gpp/formatters.js",
  "gpp/fields.js",
  "gpp/pos_angle_editor.js",
  "gpp/brightnesses_editor.js",
  "gpp/source_profile_editor.js",
  "gpp/program_observations_panel.js",
  "gpp/science_band_editor.js",
  "gpp/elevation_range_editor.js",
  "gpp/exposure_mode_editor.js",
  "gpp/scheduling_windows_editor.js",
  "gpp/finder_chart_editor.js",
  "gpp/offset_variant_editor.js",
  "gpp/spatial_offsets_editor.js",
  "gpp/observation_form.js",
  "gpp/gpp.js",
];

/** What the enums endpoint serves: a choice for each field that asks GPP. */
const ENUMS = {
  priority: ["LOW", "MEDIUM", "HIGH"],
  tooActivation: ["NONE", "RAPID", "INTERRUPTING"],
  schedulingMode: ["UNCONSTRAINED", "NO_SPLITTING", "UNINTERRUPTIBLE"],
  imageQuality: ["POINT_THREE"],
  cloudExtinction: ["POINT_THREE"],
  skyBackground: ["DARK"],
  waterVapor: ["MEDIAN"],
  band: ["V", "J"],
  brightnessUnits: ["VEGA_MAGNITUDE", "AB_MAGNITUDE"],
};

function buildWindow() {
  const dom = new JSDOM('<!DOCTYPE html><body><div id="form"></div></body>', {
    runScripts: "dangerously",
  });
  SCRIPTS.forEach((file) => {
    const script = dom.window.document.createElement("script");
    script.textContent = fs.readFileSync(path.join(js_dir, file), "utf8");
    dom.window.document.head.appendChild(script);
  });
  dom.window.console.warn = () => {};
  dom.window.console.debug = () => {};
  return dom.window;
}

async function enumFieldOptions(window) {
  const GPPModel = window.eval("GPPModel");
  const model = new GPPModel({ api: { get: async () => ENUMS } });
  await model.fetchEnums();
  return model.enumFieldOptions();
}

async function renderForm(window, schedulingConstraints, { readOnly = false } = {}) {
  const ObservationForm = window.eval("ObservationForm");
  const form = new ObservationForm(window.document.getElementById("form"), {
    observation: { priority: "MEDIUM", schedulingConstraints },
    readOnly,
    fieldOptions: await enumFieldOptions(window),
  });
  return {
    form,
    priority: window.document.getElementById("prioritySelect"),
    activation: window.document.getElementById("tooActivationSelect"),
    mode: window.document.getElementById("schedulingModeSelect"),
  };
}

function choose(select, value) {
  select.value = value;
  select.dispatchEvent(new select.ownerDocument.defaultView.Event("change"));
}

test("every served enum is offered, labelled by Lookups or its own name", async () => {
  const options = await enumFieldOptions(buildWindow());

  expect(options.schedulingMode).toEqual([
    { value: "UNCONSTRAINED", labelText: "Unconstrained" },
    { value: "NO_SPLITTING", labelText: "No Splitting" },
    { value: "UNINTERRUPTIBLE", labelText: "Uninterruptible" },
  ]);
  expect(options.imageQuality).toEqual([
    { value: "POINT_THREE", labelText: "< 0.30" },
  ]);
});

test("the scheduling selects offer what GPP serves", async () => {
  const { priority, activation, mode } = await renderForm(buildWindow(), {
    tooActivation: "NONE",
    schedulingMode: "NO_SPLITTING",
  });

  expect([...priority.options].map((o) => o.value)).toEqual(ENUMS.priority);
  expect(priority.value).toBe("MEDIUM");
  expect(activation.value).toBe("NONE");
  expect(mode.value).toBe("NO_SPLITTING");
  expect(mode.disabled).toBe(false);
});

test.each(["RAPID", "INTERRUPTING"])(
  "a %s activation fixes the mode at UNINTERRUPTIBLE",
  async (value) => {
    const { activation, mode } = await renderForm(buildWindow(), {
      tooActivation: "NONE",
      schedulingMode: "UNCONSTRAINED",
    });

    choose(activation, value);

    expect(mode.value).toBe("UNINTERRUPTIBLE");
    expect(mode.disabled).toBe(true);
  },
);

test("lowering the activation leaves the mode alone but editable", async () => {
  const { activation, mode } = await renderForm(buildWindow(), {
    tooActivation: "RAPID",
    schedulingMode: "UNINTERRUPTIBLE",
  });
  expect(mode.disabled).toBe(true);

  choose(activation, "NONE");

  expect(mode.value).toBe("UNINTERRUPTIBLE");
  expect(mode.disabled).toBe(false);
});

test("the timing windows are read from the scheduling constraints", async () => {
  const window = buildWindow();
  window.structuredClone = (value) => JSON.parse(JSON.stringify(value));
  const timingWindow = {
    inclusion: "INCLUDE",
    startUtc: "2026-10-15 00:00:00",
    end: { atUtc: "2026-10-16 00:00:00" },
  };
  const { form } = await renderForm(window, {
    tooActivation: "NONE",
    schedulingMode: "UNCONSTRAINED",
    timingWindows: [timingWindow],
  });

  expect(JSON.parse(form.getData().get("timingWindows"))).toEqual([timingWindow]);
});

/** The enum options for a program, as the model hands them to the form. */
async function programFieldOptions(window, program) {
  const GPPModel = window.eval("GPPModel");
  const model = new GPPModel({
    api: {
      get: async (url) => (url.includes("enums") ? ENUMS : { matches: [program] }),
    },
  });
  await model.fetchEnums();
  await model.fetchPrograms();
  model.getProgram(program.id);
  return model.enumFieldOptions();
}

test.each([
  ["NONE", ["NONE"]],
  ["RAPID", ["NONE", "RAPID"]],
  ["INTERRUPTING", ["NONE", "RAPID", "INTERRUPTING"]],
  [null, ["NONE", "RAPID", "INTERRUPTING"]],
])("a %p ceiling lets pick %p", async (ceiling, selectable) => {
  const { tooActivation } = await programFieldOptions(buildWindow(), {
    id: "p-1",
    tooActivationCeiling: ceiling,
  });

  expect(tooActivation.map((o) => o.value)).toEqual(ENUMS.tooActivation);
  expect(tooActivation.filter((o) => !o.disabled).map((o) => o.value)).toEqual(
    selectable,
  );
});

test.each([
  ["RAPID", "RAPID"],
  ["INTERRUPTING", "INTERRUPTING"],
  [null, "NONE"],
])("a new observation under a %p ceiling starts at %p", async (ceiling, expected) => {
  const GPPModel = buildWindow().eval("GPPModel");
  const model = new GPPModel({
    api: { get: async () => ({ matches: [{ id: "p-1", tooActivationCeiling: ceiling }] }) },
  });
  await model.fetchPrograms();
  model.getProgram("p-1");

  const { observation } = model.buildConfigurationObservation(
    { configuration: { observingMode: {} } },
    {},
  );

  expect(observation.schedulingConstraints.tooActivation).toBe(expected);
});

test("the form shows the activations above the ceiling disabled", async () => {
  const window = buildWindow();
  const ObservationForm = window.eval("ObservationForm");
  new ObservationForm(window.document.getElementById("form"), {
    observation: { schedulingConstraints: { tooActivation: "NONE" } },
    fieldOptions: await programFieldOptions(window, {
      id: "p-1",
      tooActivationCeiling: "RAPID",
    }),
  });

  const select = window.document.getElementById("tooActivationSelect");
  expect([...select.options].map((o) => [o.value, o.disabled])).toEqual([
    ["NONE", false],
    ["RAPID", false],
    ["INTERRUPTING", true],
  ]);
});

test("a read-only form keeps the mode disabled", async () => {
  const { activation, mode } = await renderForm(
    buildWindow(),
    { tooActivation: "NONE", schedulingMode: "UNCONSTRAINED" },
    { readOnly: true },
  );

  choose(activation, "NONE");

  expect(mode.disabled).toBe(true);
});

/** An approved configuration request whose target is `target`. */
function configurationRequest(id, target, mode = "GMOS_NORTH_LONG_SLIT") {
  return { id, configuration: { target, observingMode: { mode } } };
}

/** A region whose arcs are of the given types. */
function region(raType, decType) {
  return {
    region: {
      rightAscensionArc: { type: raType, start: null, end: null },
      declinationArc: { type: decType, start: null, end: null },
    },
  };
}

test("only the configurations approved for a region are offered for a ToO", async () => {
  const GPPModel = buildWindow().eval("GPPModel");
  const model = new GPPModel({
    api: {
      get: async () => ({
        matches: [
          configurationRequest("full", region("FULL", "FULL")),
          configurationRequest("range", region("PARTIAL", "FULL")),
          configurationRequest("empty", region("EMPTY", "FULL")),
          configurationRequest("fixed", {
            coordinates: { ra: { degrees: 10 }, dec: { degrees: -20 } },
            region: null,
          }),
          configurationRequest("none", null),
        ],
      }),
    },
  });

  await model.fetchTooConfigurations("p-1");

  expect(model.tooConfigurationsList.map((c) => c.id)).toEqual(["full", "range"]);
  expect(model.getTooConfiguration("fixed")).toBeUndefined();
});

/** An approved GMOS North long slit configuration over a partial region. */
function longSlitConfiguration() {
  const configuration = configurationRequest("cr-1", region("FULL", "PARTIAL"));
  configuration.configuration.observingMode = {
    instrument: "GMOS_NORTH",
    mode: "GMOS_NORTH_LONG_SLIT",
    gmosNorthLongSlit: { grating: "R831_G5302" },
  };
  configuration.configuration.conditions = {
    imageQuality: "POINT_EIGHT",
    cloudExtinction: "POINT_THREE",
    skyBackground: "DARK",
    waterVapor: "VERY_DRY",
  };
  return configuration;
}

test("a configuration's setup is short, as in Explore", () => {
  const ProgramObservationsPanel = buildWindow().eval("ProgramObservationsPanel");

  expect(ProgramObservationsPanel.configurationSetup(longSlitConfiguration())).toBe(
    "GMOS-N LongSlit R831",
  );
});

test("an imaging configuration's setup names its filters short", () => {
  const ProgramObservationsPanel = buildWindow().eval("ProgramObservationsPanel");
  const configuration = configurationRequest("cr-4", null);
  configuration.configuration.observingMode = {
    instrument: "GMOS_SOUTH",
    mode: "GMOS_SOUTH_IMAGING",
    gmosSouthImaging: { filters: ["G_PRIME", "R_PRIME_RG610"] },
  };

  expect(ProgramObservationsPanel.configurationSetup(configuration)).toBe(
    "GMOS-S Imaging g,r+RG610",
  );
});

test("a North imaging configuration's setup names its filters with the North table", () => {
  const ProgramObservationsPanel = buildWindow().eval("ProgramObservationsPanel");
  const configuration = configurationRequest("cr-5", null);
  configuration.configuration.observingMode = {
    instrument: "GMOS_NORTH",
    mode: "GMOS_NORTH_IMAGING",
    gmosNorthImaging: { filters: ["G_PRIME", "I_PRIME"] },
  };

  expect(ProgramObservationsPanel.configurationSetup(configuration)).toBe(
    "GMOS-N Imaging g,i",
  );
});

test("a configuration is labelled as observations are: its ID, then its target", () => {
  const ProgramObservationsPanel = buildWindow().eval("ProgramObservationsPanel");
  const label = (targets) =>
    ProgramObservationsPanel.configurationLabel(longSlitConfiguration(), targets);

  expect(label(["Boom5"])).toBe("cr-1 - Boom5");
  expect(label(["Boom3", "AT2026xyz"])).toBe("cr-1 - Multiple");
  expect(label([])).toBe("cr-1");
});

test("a configuration's targets are those of the observations asking for it", async () => {
  const GPPModel = buildWindow().eval("GPPModel");
  const observation = (id, configurationRequestIds, ...names) => ({
    id,
    configurationRequests: configurationRequestIds.map((crId) => ({ id: crId })),
    targetEnvironment: { asterism: names.map((name) => ({ name })) },
  });
  const model = new GPPModel({
    api: {
      get: async (url) =>
        url.includes("configuration-requests")
          ? {
              matches: ["one", "many", "none"].map((id) => ({
                ...configurationRequest(id, region("FULL", "FULL")),
                // Missing the ToO observation, as GPP leaves it out.
                applicableObservations: [],
              })),
            }
          : {
              matches: {
                results: [
                  observation("o-1", ["one", "many"], "Boom5"),
                  observation("o-2", ["one"], "Boom5"),
                  observation("o-3", ["many"], "SN-ToO"),
                  {
                    ...observation("o-4", ["one"], "Feige 34"),
                    calibrationRole: "SPECTROPHOTOMETRIC",
                  },
                  observation("o-5", ["withdrawn"], "Gone"),
                ],
              },
            },
    },
  });

  await model.fetchObservations("p-1");
  await model.fetchTooConfigurations("p-1");

  expect(Object.fromEntries(model.tooConfigurationTargets)).toEqual({
    one: ["Boom5"],
    many: ["Boom5", "SN-ToO"],
    none: [],
  });
});

/** A program's time: 10 h allocated in Band-2, as GPP serves it. */
const programTime = {
  allocations: [{ scienceBand: "BAND2", duration: { hours: 10 } }],
  timeCharge: [],
};

/** A model that fetched the given observations of a program with `programTime`. */
async function modelWithProgramTime(observations) {
  const model = new (buildWindow().eval("GPPModel"))({
    api: { get: async () => ({ program: programTime, matches: { results: observations } }) },
  });
  await model.fetchObservations("p-1");
  return model;
}

test("a new observation gets its program's time when the program has no observations yet", async () => {
  const model = await modelWithProgramTime([]);

  const { observation } = model.buildConfigurationObservation(longSlitConfiguration(), {});

  expect(observation.program).toEqual(programTime);
});

test("an existing observation gets its program's time", async () => {
  const model = await modelWithProgramTime([{ id: "o-1" }]);

  expect(model.getNormalObservation("o-1").program).toEqual(programTime);
});

test("a configuration is summed up in Explore's order: region, then conditions", () => {
  const ProgramObservationsPanel = buildWindow().eval("ProgramObservationsPanel");

  const summary = ProgramObservationsPanel.configurationSummary(longSlitConfiguration());
  expect(summary).toEqual([
    ["RA", "Full"],
    ["Dec", "Partial"],
    ["IQ", "< 0.80 arcsec"],
    ["CC", "< 0.30 mag"],
    ["SB", "Dark"],
    ["WV", "Very Dry"],
  ]);
});

test("a partial arc is summed up as its range", () => {
  const ProgramObservationsPanel = buildWindow().eval("ProgramObservationsPanel");
  const configuration = configurationRequest("cr-3", region("FULL", "PARTIAL"));
  configuration.configuration.target.region.declinationArc = {
    type: "PARTIAL",
    start: { dms: "-30:00:00.000000", degrees: 330 },
    end: { dms: "+10:30:15.250000", degrees: 10.504 },
  };

  const summary = ProgramObservationsPanel.configurationSummary(configuration);
  expect(summary.slice(0, 2)).toEqual([
    ["RA", "Full"],
    ["Dec", "-30:00:00 - +10:30:15.25"],
  ]);
});

/** A panel whose ToO select lists the long slit configuration. */
function panelWithConfiguration() {
  const window = buildWindow();
  const ProgramObservationsPanel = window.eval("ProgramObservationsPanel");
  const panel = new ProgramObservationsPanel(window.document.getElementById("form"));
  panel.updateTooConfigurations([longSlitConfiguration()]);
  const document = window.document;
  return {
    window,
    panel,
    tomSelect: document.getElementById("tooObservationSelect").tomselect,
    normalSelect: document.getElementById("normalObservationSelect"),
  };
}

/** The texts of the terms and details an option shows, in order. */
function detailsTexts(option) {
  const list = option.querySelector("dl");
  return Array.from(list.querySelectorAll("dt, dd"), (cell) => cell.textContent);
}

const LONG_SLIT_DETAILS = [
  "RA",
  "Full",
  "Dec",
  "Partial",
  "IQ",
  "< 0.80 arcsec",
  "CC",
  "< 0.30 mag",
  "SB",
  "Dark",
  "WV",
  "Very Dry",
];


test("only GMOS long slit and imaging configurations are offered for a ToO", async () => {
  const GPPModel = buildWindow().eval("GPPModel");
  const anywhere = region("FULL", "FULL");
  const model = new GPPModel({
    api: {
      get: async () => ({
        matches: [
          configurationRequest("north", anywhere, "GMOS_NORTH_LONG_SLIT"),
          configurationRequest("south", anywhere, "GMOS_SOUTH_LONG_SLIT"),
          configurationRequest("imaging-n", anywhere, "GMOS_NORTH_IMAGING"),
          configurationRequest("imaging-s", anywhere, "GMOS_SOUTH_IMAGING"),
          configurationRequest("f2", anywhere, "FLAMINGOS_2_LONG_SLIT"),
          configurationRequest("mos-n", anywhere, "GMOS_NORTH_MOS"),
          configurationRequest("mos-s", anywhere, "GMOS_SOUTH_MOS"),
          configurationRequest("ifu-n", anywhere, "GMOS_NORTH_IFU"),
          configurationRequest("ifu-s", anywhere, "GMOS_SOUTH_IFU"),
        ],
      }),
    },
  });

  await model.fetchTooConfigurations("p-1");

  expect(model.tooConfigurationsList.map((c) => c.id)).toEqual([
    "north",
    "south",
    "imaging-n",
    "imaging-s",
  ]);
});

/** An approved GMOS imaging configuration over the whole sky. */
function imagingConfiguration(site = "North") {
  const upper = site.toUpperCase();
  const configuration = configurationRequest(
    "cr-2",
    region("FULL", "FULL"),
    `GMOS_${upper}_IMAGING`,
  );
  configuration.configuration.observingMode = {
    instrument: `GMOS_${upper}`,
    mode: `GMOS_${upper}_IMAGING`,
    [`gmos${site}Imaging`]: { filters: ["G_PRIME", "R_PRIME"] },
  };
  return configuration;
}

test("an imaging configuration opens a ToO form with its filters and nothing to choose", async () => {
  const { form } = await newImagingToO();

  const data = form.getData();
  expect(data.get("hiddenObservingModeInput")).toBe("GMOS_NORTH_IMAGING");
  expect(JSON.parse(data.get("imagingFilters")).map((f) => f.filter)).toEqual([
    "G_PRIME",
    "R_PRIME",
  ]);
  expect(form.missingChoices).toEqual([]);
});

test("a program picked while another's observations are on their way lists its own alone", async () => {
  const window = buildWindow();
  const requests = [];
  const api = {
    get: (url) =>
      url.includes("program_id=")
        ? new Promise((resolve) => requests.push({ url, resolve }))
        : Promise.resolve({ matches: [{ id: "p-1" }, { id: "p-2" }] }),
  };
  const model = new (window.eval("GPPModel"))({ api });
  await model.fetchPrograms();
  const renders = [];
  const callbacks = {};
  const view = {
    bindCallback: (name, handler) => (callbacks[name] = handler),
    render: (command, parameter) => renders.push([command, parameter]),
  };
  new (window.eval("GPPController"))(model, view, {});
  // GPP answers the program's request of that kind, with that program's observations.
  const answer = async (kind, program) => {
    const request = requests.find(({ url }) => url.includes(kind) && url.includes(`=${program}`));
    request.resolve(
      kind === "observations"
        ? { matches: { results: [{ id: `o-${program}` }] } }
        : { matches: [] },
    );
    await new Promise((resolve) => setTimeout(resolve));
  };

  callbacks.selectProgram({ programId: "p-1" });
  callbacks.selectProgram({ programId: "p-2" });
  // The program picked last answers first, the one before it later.
  await answer("observations", "p-2");
  await answer("configuration-requests", "p-2");
  await answer("observations", "p-1");
  await answer("configuration-requests", "p-1");

  const listed = renders.filter(([name]) => name === "updateNormalObservations");
  expect(listed.map(([, { observations }]) => observations.map(({ id }) => id))).toEqual([
    ["o-p-2"],
  ]);
  expect(model.normalObservationsList.map(({ id }) => id)).toEqual(["o-p-2"]);
});

test("the observations select lists observations, then calibrations, and no ToO preparations", () => {
  const { window, panel } = panelWithConfiguration();
  const observations = window.document.getElementById("normalObservationSelect");

  panel.updateNormalObservations([
    { id: "o-1", title: "SN 2026a" },
    { id: "o-2", title: "Boom3", isToo: true },
    { id: "o-3", title: "Feige 34", calibrationRole: "SPECTROPHOTOMETRIC" },
    { id: "o-4", title: "AT2026xyz" },
  ]);

  // Observations first, under no heading; then the calibrations under theirs.
  const listed = Array.from(observations.children, (child) =>
    child.tagName === "OPTGROUP"
      ? `${child.label}: ${Array.from(child.children, (o) => o.value)}`
      : child.value,
  );
  expect(listed).toEqual(["", "o-1", "o-4", "Calibrations: o-3"]);
});

test("the panel's three selects are drawn by Tom Select, following their native selects", () => {
  const { window, panel } = panelWithConfiguration();
  const tomSelectOf = (id) => window.document.getElementById(id).tomselect;
  const programs = tomSelectOf("programSelect");
  const observations = tomSelectOf("normalObservationSelect");

  panel.updatePrograms([{ id: "p-1", name: "Rubin alerts" }]);
  panel.updateNormalObservations([
    { id: "o-1", title: "SN 2026a" },
    { id: "o-2", title: "Feige 34", calibrationRole: "SPECTROPHOTOMETRIC" },
  ]);

  expect(programs.options["p-1"].text).toBe("p-1 - Rubin alerts");
  expect(programs.isDisabled).toBe(false);
  // The observations keep their calibrations group.
  expect(observations.options["o-1"].optgroup).toBeUndefined();
  expect(observations.options["o-2"].optgroup).toBeDefined();
  expect(tomSelectOf("tooObservationSelect").getOption("cr-1", true).classList).toContain(
    "too-configuration-option",
  );

  panel.clearNormalSelect();
  panel.toggleNormalSelect(true);
  expect(Object.keys(observations.options)).toEqual([]);
  expect(observations.isDisabled).toBe(true);
});

test("the ToO select lists one line per configuration, with no search", () => {
  const { tomSelect } = panelWithConfiguration();

  expect(tomSelect.options["cr-1"].text).toBe("cr-1");
  expect(tomSelect.control_input.readOnly).toBe(true);
  expect(tomSelect.isDisabled).toBe(false);
});

test("each ToO option shows its configuration's details under its label", () => {
  const { tomSelect } = panelWithConfiguration();
  tomSelect.refreshOptions(false);
  const option = tomSelect.getOption("cr-1");

  expect(option.firstChild.textContent).toBe("cr-1");
  // Its setup first, then the rest.
  expect(option.querySelector(".too-configuration-setup").textContent).toBe(
    "GMOS-N LongSlit R831",
  );
  expect(detailsTexts(option)).toEqual(LONG_SLIT_DETAILS);
  // One div around each term and its detail, as a description list allows.
  const list = option.querySelector("dl");
  for (const group of list.children) {
    expect(Array.from(group.children, (cell) => cell.tagName)).toEqual(["DT", "DD"]);
  }
});

test("hovering a ToO option highlights it", () => {
  const { window, tomSelect } = panelWithConfiguration();
  tomSelect.refreshOptions(false);
  const option = tomSelect.getOption("cr-1");

  option.dispatchEvent(new window.MouseEvent("mouseover", { bubbles: true }));

  expect(option.classList).toContain("active");
});

test("picking a ToO configuration reports it", () => {
  const { panel, tomSelect } = panelWithConfiguration();
  const picked = [];
  panel.onTooSelect((id) => picked.push(id));

  tomSelect.addItem("cr-1");

  expect(picked).toEqual(["cr-1"]);
});

test("picking an observation or clearing the ToO select empties its choice", () => {
  const { window, panel, tomSelect, normalSelect } = panelWithConfiguration();
  panel.onTooSelect(() => {});
  panel.onNormalSelect(() => {});

  tomSelect.addItem("cr-1");
  normalSelect.dispatchEvent(new window.Event("change"));
  expect(tomSelect.getValue()).toBe("");

  tomSelect.addItem("cr-1");
  panel.clearTooSelect();
  panel.toggleTooSelect(true);
  expect(Object.keys(tomSelect.options)).toEqual([]);
  expect(tomSelect.isDisabled).toBe(true);
});

/** GPP's telescope configs along the slit, guided unless listed as not. */
function alongSlit(qs, unguided = []) {
  return {
    offsetMode: "NOD_ALONG_SLIT",
    alongSlit: qs.map((q, i) => ({
      q: { arcseconds: q },
      guiding: unguided.includes(i) ? "DISABLED" : "ENABLED",
    })),
    toSky: null,
  };
}

function renderSpatialOffsets(window, data, { readOnly = false } = {}) {
  const SpatialOffsetsEditor = window.eval("SpatialOffsetsEditor");
  const parent = window.document.getElementById("form");
  const editor = new SpatialOffsetsEditor(parent, { data, readOnly });
  const offsets = () =>
    [...parent.querySelectorAll("#spatial-offsets-list > div")].map((row) =>
      [...row.querySelectorAll("input")].map((input) => input.value),
    );
  return {
    editor,
    parent,
    offsets,
    mode: parent.querySelector("#spatial-offsets-mode"),
    rowButtons: (index) =>
      parent.querySelectorAll("#spatial-offsets-list > div")[index].querySelectorAll("button"),
    add: [...parent.querySelectorAll("button")].find((b) => b.textContent.includes("Add")),
  };
}

function type(input, value) {
  input.value = value;
  input.dispatchEvent(new input.ownerDocument.defaultView.Event("change"));
}

test("the spatial offsets show the explicit configs, or else the default ones", () => {
  const defaults = renderSpatialOffsets(buildWindow(), {
    defaultTelescopeConfigs: alongSlit([0, 15, -15]),
    explicitTelescopeConfigs: null,
  });
  expect(defaults.mode.value).toBe("NOD_ALONG_SLIT");
  expect(defaults.offsets()).toEqual([
    ["0.00", "0.00"],
    ["0.00", "15.00"],
    ["0.00", "-15.00"],
  ]);

  const explicit = renderSpatialOffsets(buildWindow(), {
    defaultTelescopeConfigs: alongSlit([0, 15, -15]),
    explicitTelescopeConfigs: {
      offsetMode: "NOD_TO_SKY",
      alongSlit: null,
      toSky: [{ offset: { p: { arcseconds: 30 }, q: { arcseconds: 1.5 } }, guiding: "DISABLED" }],
    },
  });
  expect(explicit.mode.value).toBe("NOD_TO_SKY");
  expect(explicit.offsets()).toEqual([["30.00", "1.50"]]);
  expect(explicit.rowButtons(0)[0].classList.contains("btn-outline-secondary")).toBe(true);
});

test("the offset modes are offered as Explore labels them", () => {
  const { mode } = renderSpatialOffsets(buildWindow(), {});

  expect([...mode.options].map((o) => [o.value, o.textContent])).toEqual([
    ["NOD_ALONG_SLIT", "Nod along slit"],
    ["NOD_TO_SKY", "Nod to sky"],
  ]);
});

test("each offset mode keeps its own offsets, starting from GPP's defaults", () => {
  const { mode, offsets, parent } = renderSpatialOffsets(buildWindow(), {});
  expect(offsets()).toEqual([
    ["0.00", "0.00"],
    ["0.00", "15.00"],
    ["0.00", "-15.00"],
  ]);
  type(parent.querySelector("#spatial-offsets-q-1"), "10");

  choose(mode, "NOD_TO_SKY");
  expect(offsets()).toEqual([["0.00", "0.00"]]);

  choose(mode, "NOD_ALONG_SLIT");
  expect(offsets()).toEqual([
    ["0.00", "0.00"],
    ["0.00", "10.00"],
    ["0.00", "-15.00"],
  ]);
});

test("the spatial offsets are sent as GPP's telescope configs", () => {
  const { editor, parent, rowButtons, add } = renderSpatialOffsets(buildWindow(), {
    defaultTelescopeConfigs: alongSlit([0, 15, -15]),
  });

  rowButtons(1)[0].click();
  rowButtons(2)[1].click();
  add.click();
  type(parent.querySelector("#spatial-offsets-q-2"), "-7.5");

  expect(editor.getValues()).toEqual({
    offsetMode: "NOD_ALONG_SLIT",
    alongSlit: [
      { q: { arcseconds: 0 }, guiding: "ENABLED" },
      { q: { arcseconds: 15 }, guiding: "DISABLED" },
      { q: { arcseconds: -7.5 }, guiding: "ENABLED" },
    ],
  });
});

test("offsets to sky are sent with both axes", () => {
  const { editor, mode, parent } = renderSpatialOffsets(buildWindow(), {});

  choose(mode, "NOD_TO_SKY");
  type(parent.querySelector("#spatial-offsets-p-0"), "30");

  expect(editor.getValues()).toEqual({
    offsetMode: "NOD_TO_SKY",
    toSky: [
      { offset: { p: { arcseconds: 30 }, q: { arcseconds: 0 } }, guiding: "ENABLED" },
    ],
  });
});

test("each axis of an offset shows its unit, in either mode", () => {
  const { mode, parent } = renderSpatialOffsets(buildWindow(), {});
  const labels = () =>
    [...parent.querySelectorAll("#spatial-offsets-list > div")][0].querySelectorAll(
      ".input-group-text",
    );
  const expected = ["p", "arcsec", "q", "arcsec"];

  expect([...labels()].map((l) => l.textContent)).toEqual(expected);

  choose(mode, "NOD_TO_SKY");
  expect([...labels()].map((l) => l.textContent)).toEqual(expected);
});

test("p is locked along the slit and editable to sky", () => {
  const { mode, parent } = renderSpatialOffsets(buildWindow(), {});
  const p = () => parent.querySelector("#spatial-offsets-p-0");
  const q = () => parent.querySelector("#spatial-offsets-q-0");

  expect([p().disabled, q().disabled]).toEqual([true, false]);

  choose(mode, "NOD_TO_SKY");
  expect([p().disabled, q().disabled]).toEqual([false, false]);
});

test("the first spatial offset cannot be removed", () => {
  const { offsets, rowButtons } = renderSpatialOffsets(buildWindow(), {
    defaultTelescopeConfigs: alongSlit([0]),
  });

  const remove = rowButtons(0)[1];
  expect(remove.classList.contains("invisible")).toBe(true);
  remove.click();
  expect(offsets()).toEqual([["0.00", "0.00"]]);
});

test("read-only spatial offsets cannot be edited", () => {
  const { parent } = renderSpatialOffsets(
    buildWindow(),
    { defaultTelescopeConfigs: alongSlit([0, 15]) },
    { readOnly: true },
  );

  const controls = parent.querySelectorAll("input, select, button");
  expect(controls.length).toBeGreaterThan(0);
  controls.forEach((control) => expect(control.disabled).toBe(true));
});

test("a long slit form submits its spatial offsets once changed", async () => {
  const window = buildWindow();
  const ObservationForm = window.eval("ObservationForm");
  const form = new ObservationForm(window.document.getElementById("form"), {
    observation: {
      priority: "MEDIUM",
      schedulingConstraints: { tooActivation: "NONE", schedulingMode: "UNCONSTRAINED" },
      observingMode: {
        mode: "GMOS_NORTH_LONG_SLIT",
        gmosNorthLongSlit: { defaultTelescopeConfigs: alongSlit([0, 15, -15], [2]) },
      },
    },
    fieldOptions: await enumFieldOptions(window),
  });
  const third = window.document.querySelectorAll("#spatial-offsets-list > div")[2];
  type(third.querySelectorAll("input")[1], "-10");

  expect(JSON.parse(form.getData().get("spatialOffsets"))).toEqual({
    offsetMode: "NOD_ALONG_SLIT",
    alongSlit: [
      { q: { arcseconds: 0 }, guiding: "ENABLED" },
      { q: { arcseconds: 15 }, guiding: "ENABLED" },
      { q: { arcseconds: -10 }, guiding: "DISABLED" },
    ],
  });
});

/** The labels of a section of the form, in the order they are read. */
const sectionLabels = (document, section) =>
  [...document.querySelectorAll(`#section-${section} label.form-label`)]
    .map((label) => label.textContent.trim())
    .filter(Boolean);

/** An existing long slit observation of a sidereal target, as GPP serves it. */
async function renderExistingLongSlit(filter = null) {
  const window = buildWindow();
  new (window.eval("ObservationForm"))(window.document.getElementById("form"), {
    observation: {
      id: "o-1",
      priority: "MEDIUM",
      schedulingConstraints: { tooActivation: "NONE", schedulingMode: "UNCONSTRAINED" },
      program: { allocations: [], timeCharge: [] },
      targetEnvironment: {
        firstScienceTarget: {
          sidereal: { ra: { hms: "10:00:00.000" }, dec: { dms: "+20:00:00.00" } },
          sourceProfile: {
            point: { bandNormalized: { sed: { blackBodyTempK: 6000 }, brightnesses: [] } },
          },
        },
      },
      observingMode: {
        instrument: "GMOS_NORTH",
        mode: "GMOS_NORTH_LONG_SLIT",
        gmosNorthLongSlit: { grating: "R400_G5310", filter },
      },
    },
    fieldOptions: await enumFieldOptions(window),
  });
  return window.document;
}

test("Details reads the observation first, then its target, next to its brightnesses", async () => {
  const document = await renderExistingLongSlit();

  expect(sectionLabels(document, "details")).toEqual([
    "ID",
    "Reference",
    "State",
    "Priority",
    "Science Band",
    "ToO Activation",
    "Scheduling Mode",
    "Title",
    "Discovery Survey",
    "Observer Notes",
    "Right Ascension",
    "Declination",
    "μ Right Ascension",
    "μ Declination",
    "Parallax",
    "Radial Velocity",
    "Profile",
    "SED",
    "Temperature",
  ]);
});

test("Configuration reads as Explore's: the light's path, its wavelengths, then the pointing", async () => {
  const labels = sectionLabels(await renderExistingLongSlit(), "configuration");

  expect(labels.slice(0, 8)).toEqual([
    "Instrument",
    "Grating",
    "Filter",
    "FPU",
    "Central λ",
    "λ Dithers",
    "Position Angle",
    "Spatial Offsets",
  ]);
  expect(labels.filter((label) => label === "Position Angle")).toHaveLength(1);
});

test("an observation in a mode GOATS has no fields for still shows its position angle", async () => {
  const window = buildWindow();
  new (window.eval("ObservationForm"))(window.document.getElementById("form"), {
    observation: observationIn("GMOS_NORTH_IFU"),
    fieldOptions: await enumFieldOptions(window),
  });

  expect(sectionLabels(window.document, "configuration")).toEqual(["Position Angle"]);
});

test.each([
  [null, "None"],
  ["OG515", "OG515"],
  ["R_PRIME", "r"],
  ["G_PRIME_OG515", "g+OG515"],
])("an existing observation with filter %s shows %s", async (filter, label) => {
  const select = (await renderExistingLongSlit(filter)).getElementById("filterSelect");

  expect(select.selectedOptions[0].textContent).toBe(label);
  expect(select.value).toBe(filter ?? "");
});

test("a black body's temperature is in kelvin", async () => {
  const input = (await renderExistingLongSlit()).getElementById("sedBlackBodyTempK");

  expect(input.nextElementSibling.textContent).toBe("K");
});

test("brightnesses show bands and units as Explore names them, and keep GPP's names", () => {
  const window = buildWindow();
  const BrightnessesEditor = window.eval("BrightnessesEditor");
  new BrightnessesEditor(window.document.getElementById("form"), {
    data: [{ band: "SLOAN_R", value: 18.5, units: "AB_MAGNITUDE" }],
  });
  const shown = (id) => {
    const select = window.document.getElementById(id);
    return [select.value, select.selectedOptions[0].textContent];
  };

  expect(shown("brightnessBandSelect0")).toEqual(["SLOAN_R", "r"]);
  expect(shown("brightnessUnitsSelect0")).toEqual(["AB_MAGNITUDE", "AB mag"]);
});

test("a science band is named as Explore names it", () => {
  const window = buildWindow();
  const parent = window.document.getElementById("form");
  new (window.eval("ScienceBandEditor"))(parent, {
    data: ["BAND2", [{ scienceBand: "BAND2", duration: { hours: 10 } }], []],
  });

  expect(parent.querySelector("button.form-select").textContent).toBe("Band-2");
});

test("each offset's buttons say what they do", () => {
  const { rowButtons } = renderSpatialOffsets(buildWindow(), {
    defaultTelescopeConfigs: alongSlit([0, 15], [1]),
  });
  const said = (index) => [...rowButtons(index)].map((button) => button.title);

  expect(said(0)).toEqual(["Guiding on", "Remove"]);
  expect(said(1)).toEqual(["Guiding off", "Remove"]);
});

/** A form showing an observation in `state`, in the given form mode. */
async function renderStateForm(
  state,
  mode = "normal",
  { validTransitions, calculationState } = {},
) {
  const window = buildWindow();
  window.structuredClone = (value) => JSON.parse(JSON.stringify(value));
  const ObservationForm = window.eval("ObservationForm");
  const form = new ObservationForm(window.document.getElementById("form"), {
    observation: {
      priority: "MEDIUM",
      schedulingConstraints: { tooActivation: "NONE", schedulingMode: "UNCONSTRAINED" },
      workflow: { calculationState, value: { state, validTransitions } },
    },
    mode,
    fieldOptions: await enumFieldOptions(window),
  });
  return { form, state: window.document.getElementById("workflowStateSelect") };
}

test("an existing observation's state left as read is not sent, so GPP keeps it", async () => {
  const { form, state } = await renderStateForm("UNAPPROVED");

  expect(state.value).toBe("UNAPPROVED");
  expect(form.getData().has("workflowStateSelect")).toBe(false);
});

test("an existing observation's state is sent once the user changes it", async () => {
  const { form, state } = await renderStateForm("READY");

  choose(state, "INACTIVE");

  expect(form.getData().get("workflowStateSelect")).toBe("INACTIVE");
});

test("a new observation always sends its state", async () => {
  const { form } = await renderStateForm("DEFINED", "too");

  expect(form.getData().get("workflowStateSelect")).toBe("DEFINED");
});

/** The states the select shows. */
const shownStates = (select) => [...select.options].map((option) => option.value);

test.each([
  ["UNDEFINED", ["INACTIVE"], ["INACTIVE", "UNDEFINED"]],
  ["DEFINED", ["INACTIVE"], ["DEFINED", "INACTIVE"]],
  ["DEFINED", ["INACTIVE", "READY"], ["READY", "DEFINED", "INACTIVE"]],
  // GPP takes an inactive observation back to a state only GPP sets.
  ["INACTIVE", ["UNAPPROVED"], ["INACTIVE", "UNAPPROVED"]],
  ["COMPLETED", [], ["COMPLETED"]],
])("from %s, with %j allowed, only %j are shown", async (current, allowed, shown) => {
  const { state } = await renderStateForm(current, "normal", {
    validTransitions: allowed,
    calculationState: "READY",
  });

  expect(shownStates(state)).toEqual(shown);
  expect(state.value).toBe(current);
  expect([...state.options].some((option) => option.disabled)).toBe(false);
});

test.each([
  ["READY", "Ready"],
  ["DEFINED", "Defined"],
  ["INACTIVE", "Inactive"],
  ["ONGOING", "Ongoing"],
  ["SUSPENDED", "Suspended"],
  ["COMPLETED", "Completed"],
  ["UNAPPROVED", "Unapproved"],
  ["UNDEFINED", "Undefined"],
])("an observation in %s shows its state as %s", async (current, label) => {
  const { state } = await renderStateForm(current, "normal", {
    validTransitions: [],
    calculationState: "READY",
  });

  expect(state.selectedOptions[0].textContent).toBe(label);
});

test("a new observation offers only the states users set", async () => {
  const { state } = await renderStateForm("DEFINED", "too");

  expect(shownStates(state)).toEqual(["READY", "DEFINED", "INACTIVE"]);
});

test("a state GPP allows is sent, even one the form does not offer on its own", async () => {
  const { form, state } = await renderStateForm("INACTIVE", "normal", {
    validTransitions: ["UNAPPROVED"],
  });

  choose(state, "UNAPPROVED");

  expect(form.getData().get("workflowStateSelect")).toBe("UNAPPROVED");
});

test("a state can be changed back to the one read, and is then not sent", async () => {
  const { form, state } = await renderStateForm("UNDEFINED", "normal", {
    validTransitions: ["INACTIVE"],
  });

  choose(state, "INACTIVE");
  choose(state, "UNDEFINED");

  expect(state.value).toBe("UNDEFINED");
  expect(form.getData().has("workflowStateSelect")).toBe(false);
});

test.each(["PENDING", "CALCULATING", "RETRY"])(
  "while GPP's calculation is %s, its transitions are not relied on",
  async (calculationState) => {
    const { state } = await renderStateForm("UNDEFINED", "normal", {
      validTransitions: ["INACTIVE"],
      calculationState,
    });

    expect(shownStates(state)).toEqual(["READY", "DEFINED", "INACTIVE", "UNDEFINED"]);
  },
);

test("a new observation shows only the states it may start in", async () => {
  const { state } = await renderStateForm("DEFINED", "too");

  expect(shownStates(state)).toEqual(["READY", "DEFINED", "INACTIVE"]);
});

/** An observation in `mode`, as the observations list serves it. */
function observationIn(mode, extra = {}) {
  return {
    priority: "MEDIUM",
    schedulingConstraints: { tooActivation: "NONE", schedulingMode: "UNCONSTRAINED" },
    observingMode: { mode },
    ...extra,
  };
}

test("a mode GOATS cannot edit is said above the form", async () => {
  const window = buildWindow();
  const ObservationForm = window.eval("ObservationForm");
  new ObservationForm(window.document.getElementById("form"), {
    observation: observationIn("GMOS_NORTH_IFU"),
    fieldOptions: await enumFieldOptions(window),
  });

  const form = window.document.querySelector("#form form");
  const notice = form.firstElementChild.querySelector(".alert-info");
  expect(notice.textContent.trim()).toBe(
    "GOATS cannot edit GMOS North IFU observations yet.",
  );
});

test.each([
  ["a mode GOATS edits", observationIn("GMOS_NORTH_LONG_SLIT")],
  ["a calibration, whose state any mode lets GOATS edit", observationIn("GMOS_NORTH_IFU", { calibrationRole: "TELLURIC" })],
  ["an observation with no mode yet", observationIn(undefined)],
])("%s has no notice", async (_, observation) => {
  const window = buildWindow();
  const ObservationForm = window.eval("ObservationForm");
  new ObservationForm(window.document.getElementById("form"), {
    observation,
    // Every choice given, as GPP gives them, long slit's included.
    fieldOptions: {
      ...(await enumFieldOptions(window)),
      filter: R400_FILTERS,
      fpu: [{ value: "LONG_SLIT_1_00", labelText: "Longslit 1.00 arcsec" }],
    },
  });

  expect(window.document.querySelector(".alert-info")).toBeNull();
});

test("the scheduling windows say where a new one is added, apart from those there are", async () => {
  const document = await renderExistingLongSlit("OG515");
  const labels = [...document.querySelectorAll("#section-scheduling-windows .form-label")];

  expect(labels.map((label) => label.textContent)).toContain("New window");
});

test("an observation GOATS cannot edit is read-only and cannot be updated", async () => {
  const window = buildWindow();
  const GPPView = window.eval("GPPView");
  const GPPTemplate = window.eval("GPPTemplate");
  const view = new GPPView(new GPPTemplate({}), window.document.body, {});
  const fieldOptions = await enumFieldOptions(window);
  const update = window.document.getElementById("updateButton");

  view.render("updateNormalObservation", {
    observation: observationIn("GMOS_NORTH_LONG_SLIT"),
    fieldOptions,
  });
  expect(update.disabled).toBe(false);
  expect(window.document.getElementById("prioritySelect").disabled).toBe(false);

  view.render("updateNormalObservation", {
    observation: observationIn("GMOS_NORTH_IFU"),
    fieldOptions,
  });
  expect(update.disabled).toBe(true);
  expect(window.document.getElementById("prioritySelect").disabled).toBe(true);
  expect(window.document.querySelector(".alert-info")).not.toBeNull();
});

test.each([
  ["an air mass", { airMass: { min: 1.2, max: 1.8 }, hourAngle: null }, "Air Mass", "1.2", "1.8", "", ""],
  ["an hour angle", { airMass: null, hourAngle: { minHours: -2, maxHours: 2.5 } }, "Hour Angle", "", "", "-2", "2.5"],
])("an observation with %s range shows it, and sends it untouched", async (_, elevationRange, mode, amMin, amMax, haMin, haMax) => {
  const window = buildWindow();
  window.structuredClone = (value) => JSON.parse(JSON.stringify(value));
  const form = new (window.eval("ObservationForm"))(window.document.getElementById("form"), {
    observation: { priority: "MEDIUM", constraintSet: { elevationRange } },
    fieldOptions: await enumFieldOptions(window),
  });
  const data = form.getData();
  const shown = (id) => !window.document.getElementById(id).closest(".d-none");

  expect(data.get("elevationRangeSelect")).toBe(mode);
  expect([data.get("airMassMinimumInput"), data.get("airMassMaximumInput")]).toEqual([amMin, amMax]);
  expect([data.get("haMinimumInput"), data.get("haMaximumInput")]).toEqual([haMin, haMax]);
  expect(shown("haMinimumInput")).toBe(mode === "Hour Angle");
  expect(shown("airMassMinimumInput")).toBe(mode === "Air Mass");
});

/**
 * What GPP says of some filters with the R400: the wavelengths they cover and the
 * one recommended, which RG780 does not cover. No filter leaves the grating's.
 */
const R400_WAVELENGTHS = {
  "": [360, 1030, 764],
  GG455: [460, 1030, 764],
  OG515: [520, 1030, 764],
  RG610: [610, 1030, 764],
  CA_T: [780, 933, 860],
  RG780: [780, 1030, 764],
};

/** The resolution GPP rates the R400 at with each slit. */
const R400_RESOLUTIONS = { LONG_SLIT_0_50: 1918, LONG_SLIT_1_00: 959 };

/** The slits of the R400 in long slit, as GPP labels them. */
const R400_SLITS = { LONG_SLIT_0_50: '0.50"', LONG_SLIT_1_00: '1.0"' };

/** An option of the observatory, as GPP serves it; MOS ones have no FPU. */
const configOption = (fpu, filter, grating = "R400_G5310", arm = "gmosNorth") => {
  const [min, max, optimal] = R400_WAVELENGTHS[filter ?? ""] ?? R400_WAVELENGTHS[""];
  return {
    fpuLabel: R400_SLITS[fpu] ?? fpu,
    filterLabel: filter === "CA_T" ? "CaT" : filter,
    wavelengthMin: { nanometers: min },
    wavelengthMax: { nanometers: max },
    wavelengthOptimal: { nanometers: optimal },
    resolution: R400_RESOLUTIONS[fpu],
    [arm]: { fpu, grating, filter },
  };
};

/** The options with the R400, in long slit and not, and one with another grating. */
const configOptions = (grating = "R400_G5310", arm = "gmosNorth") => ({
  spectroscopy: [
    configOption("IFU_RED", "R_PRIME", grating, arm),
    configOption("LONG_SLIT_0_50", null, grating, arm),
    configOption("LONG_SLIT_0_50", "OG515", grating, arm),
    configOption("LONG_SLIT_1_00", "OG515", grating, arm),
    configOption("LONG_SLIT_1_00", "GG455", grating, arm),
    configOption(null, "Z_PRIME", grating, arm),
    configOption("NS3", "I_PRIME", grating, arm),
    configOption("IFU2_SLITS", "CA_T", grating, arm),
    configOption("LONG_SLIT_1_00", "RG610", "R831", arm),
  ],
  imaging: [],
});

const R400_FILTERS = [
  { value: "", labelText: "None" },
  { value: "OG515", labelText: "OG515" },
  { value: "GG455", labelText: "GG455" },
];

/** A long slit observation with a filter, or without one. */
const longSlit = (filter) => ({
  id: "o-1",
  priority: "MEDIUM",
  schedulingConstraints: { tooActivation: "NONE", schedulingMode: "UNCONSTRAINED" },
  observingMode: {
    instrument: "GMOS_NORTH",
    mode: "GMOS_NORTH_LONG_SLIT",
    gmosNorthLongSlit: { grating: "R400_G5310", filter },
  },
});

test.each([
  ["gmosNorth", "gmosNorthLongSlit", "GMOS_NORTH"],
  ["gmosSouth", "gmosSouthLongSlit", "GMOS_SOUTH"],
])("a new %s long slit observation offers only long slit FPUs and their filters", (arm, setup, instrument) => {
  const GPPModel = buildWindow().eval("GPPModel");
  const { fieldOptions } = new GPPModel({ api: {} }).buildConfigurationObservation(
    { configuration: { observingMode: { instrument, [setup]: { grating: "R400" } } } },
    configOptions("R400", arm),
  );

  expect(fieldOptions.fpu.map(({ value }) => value)).toEqual(["", "LONG_SLIT_0_50", "LONG_SLIT_1_00"]);
  expect(fieldOptions.filter).toEqual(R400_FILTERS);
});

/** The long slit options of the observatory with the R400, every slit with every filter. */
const R400_LONG_SLIT = [null, "GG455", "CA_T", "RG780"].flatMap((filter) =>
  ["LONG_SLIT_0_50", "LONG_SLIT_1_00"].map((fpu) => configOption(fpu, filter)),
);

/** A new long slit observation from an approved R400, as the model builds it. */
function newLongSlit(window = buildWindow(), spectroscopy = R400_LONG_SLIT) {
  return new (window.eval("GPPModel"))({ api: {} }).buildConfigurationObservation(
    {
      configuration: {
        observingMode: {
          instrument: "GMOS_NORTH",
          mode: "GMOS_NORTH_LONG_SLIT",
          gmosNorthLongSlit: { grating: "R400_G5310" },
        },
      },
    },
    { spectroscopy, imaging: [] },
  );
}

test("a new long slit observation knows what each filter passes, and the wavelength recommended", () => {
  const { fieldOptions } = newLongSlit(buildWindow(), configOptions().spectroscopy);

  expect(fieldOptions.filterWavelengths).toEqual({
    "": { min: 360, max: 1030, recommended: 764 },
    OG515: { min: 520, max: 1030, recommended: 764 },
    GG455: { min: 460, max: 1030, recommended: 764 },
  });
});

test("a filter has no recommended wavelength when the observatory recommends one it does not pass", () => {
  const { CA_T, RG780 } = newLongSlit().fieldOptions.filterWavelengths;

  expect(CA_T).toEqual({ min: 780, max: 933, recommended: 860 });
  expect(RG780.recommended).toBeNull();
});

test("the FPUs of a new long slit observation are named as GOATS names them, mode included", () => {
  const { fieldOptions } = newLongSlit();

  expect(fieldOptions.fpu).toEqual([
    { value: "", labelText: "" },
    { value: "LONG_SLIT_0_50", labelText: "Longslit 0.50 arcsec" },
    { value: "LONG_SLIT_1_00", labelText: "Longslit 1.00 arcsec" },
  ]);
});

test("a new long slit observation opens with no filter, at the wavelength recommended without one", () => {
  const { observation } = newLongSlit();

  expect(observation.observingMode.gmosNorthLongSlit).toEqual({
    grating: "R400_G5310",
    centralWavelength: { nanometers: 764 },
  });
});

/** The form of a new long slit observation, with its FPU and Filter dropdowns. */
async function renderNewLongSlit() {
  const window = buildWindow();
  window.structuredClone = (value) => JSON.parse(JSON.stringify(value));
  const { observation, fieldOptions } = newLongSlit(window);
  const form = new (window.eval("ObservationForm"))(window.document.getElementById("form"), {
    observation,
    mode: "too",
    fieldOptions: { ...(await enumFieldOptions(window)), ...fieldOptions },
  });
  const byId = (id) => window.document.getElementById(id);
  return {
    form,
    fpu: byId("fpuSelect"),
    filter: byId("filterSelect"),
    wavelength: byId("centralWavelengthInput"),
    dithers: byId("wavelengthDithersInput"),
  };
}

/** What a dropdown offers, and what it shows once one is chosen. */
const offered = (select) => [...select.options].map((option) => option.textContent);
const shown = (select) => select.selectedOptions[0]?.textContent;

/** Choose an option of a dropdown, as the user does. */
function pick(select, value) {
  select.value = value;
  select.dispatchEvent(new select.ownerDocument.defaultView.Event("change"));
}

/** Type in a field, as the user does. */
function typeIn(input, value) {
  input.value = value;
  input.dispatchEvent(new input.ownerDocument.defaultView.Event("input"));
}

const isOutlined = (input) => input.classList.contains("border-danger");

test("the FPU and Filter dropdowns list names only, as Explore does", async () => {
  const { fpu, filter } = await renderNewLongSlit();

  expect(offered(fpu)).toEqual(["", "Longslit 0.50 arcsec", "Longslit 1.00 arcsec"]);
  expect(offered(filter)).toEqual(["None", "GG455", "CaT", "RG780"]);

  pick(fpu, "LONG_SLIT_1_00");
  pick(filter, "CA_T");

  expect([shown(fpu), shown(filter)]).toEqual(["Longslit 1.00 arcsec", "CaT"]);
});

test("the FPU is asked for, outlined only once the form is checked, until it is chosen", async () => {
  const { form, fpu } = await renderNewLongSlit();

  expect([fpu.value, fpu.getAttribute("aria-required"), isOutlined(fpu)]).toEqual([
    "",
    "true",
    false,
  ]);
  expect(form.checkRequired()).toContain("FPU");
  expect(isOutlined(fpu)).toBe(true);

  pick(fpu, "LONG_SLIT_0_50");

  expect(isOutlined(fpu)).toBe(false);
});

test("a required field left empty is outlined once it is left, not before", async () => {
  const { wavelength } = await renderNewLongSlit();
  const window = wavelength.ownerDocument.defaultView;

  typeIn(wavelength, "");
  expect(isOutlined(wavelength)).toBe(false);

  wavelength.dispatchEvent(new window.Event("blur"));
  expect(isOutlined(wavelength)).toBe(true);
});

test("the FPU and filter chosen are what is sent, and no filter until one is chosen", async () => {
  const { form, fpu, filter } = await renderNewLongSlit();

  pick(fpu, "LONG_SLIT_1_00");
  expect(form.getData().has("filterSelect")).toBe(false);

  pick(filter, "CA_T");
  const data = form.getData();
  expect(data.get("fpuSelect")).toBe("LONG_SLIT_1_00");
  expect(data.get("filterSelect")).toBe("CA_T");
});

test("with no filter, the wavelength is the one recommended without one", async () => {
  const { filter, wavelength } = await renderNewLongSlit();

  expect(filter.value).toBe("");
  expect(wavelength.value).toBe("764");
  expect(isOutlined(wavelength)).toBe(false);
  expect(wavelength.getAttribute("aria-invalid")).toBe("false");
});

test("choosing a filter puts in the wavelength recommended with it, with no note", async () => {
  const { filter, wavelength } = await renderNewLongSlit();

  pick(filter, "CA_T");

  expect(wavelength.value).toBe("860");
  expect(isOutlined(wavelength)).toBe(false);
  expect(wavelength.closest("[class*=col-]").querySelector(".form-text")).toBeNull();
});

test("a filter recommending a wavelength it does not pass leaves it to be answered", async () => {
  const { form, filter, wavelength } = await renderNewLongSlit();

  pick(filter, "RG780");

  expect([wavelength.value, isOutlined(wavelength)]).toEqual(["", false]);
  expect(form.checkRequired()).toContain("Central λ");
  expect(isOutlined(wavelength)).toBe(true);
});

test("a typed wavelength stays whatever the filter, outlined while the filter does not pass it", async () => {
  const { filter, wavelength } = await renderNewLongSlit();

  typeIn(wavelength, "700");
  expect(isOutlined(wavelength)).toBe(false);

  pick(filter, "CA_T");
  expect(wavelength.value).toBe("700");
  expect(isOutlined(wavelength)).toBe(true);
  expect(wavelength.getAttribute("aria-invalid")).toBe("true");

  pick(filter, "GG455");
  expect(wavelength.value).toBe("700");
  expect(isOutlined(wavelength)).toBe(false);
  expect(wavelength.getAttribute("aria-invalid")).toBe("false");
});

test("a wavelength typed outside what the filter passes is outlined as it is typed", async () => {
  const { filter, wavelength } = await renderNewLongSlit();
  pick(filter, "CA_T");

  typeIn(wavelength, "950");
  expect(isOutlined(wavelength)).toBe(true);

  typeIn(wavelength, "900");
  expect(isOutlined(wavelength)).toBe(false);
});

test("a wavelength the user cleared is put in again by the next filter", async () => {
  const { filter, wavelength } = await renderNewLongSlit();

  typeIn(wavelength, "700");
  typeIn(wavelength, "");
  pick(filter, "CA_T");

  expect(wavelength.value).toBe("860");
  expect(isOutlined(wavelength)).toBe(false);
});

test("a new long slit observation shows the λ dithers GPP takes by default, without sending them", async () => {
  const { form, dithers } = await renderNewLongSlit();

  expect(dithers.value).toBe("");
  expect(dithers.placeholder).toBe("0.0, 8.0, -8.0");
  expect(form.getData().has("wavelengthDithersInput")).toBe(false);
});

test.each([
  ["R400_G5310", "gmosNorth", "gmosNorthLongSlit", "GMOS_NORTH", [0, 8, -8]],
  ["B1200_G5321", "gmosSouth", "gmosSouthLongSlit", "GMOS_SOUTH", [0, 5, -5]],
  ["R150_G5326", "gmosSouth", "gmosSouthLongSlit", "GMOS_SOUTH", [0, 20, -20]],
])("the λ dithers GPP takes by default with the %s", (grating, arm, setup, instrument, expected) => {
  const GPPModel = buildWindow().eval("GPPModel");
  const { fieldOptions } = new GPPModel({ api: {} }).buildConfigurationObservation(
    { configuration: { observingMode: { instrument, [setup]: { grating } } } },
    configOptions(grating, arm),
  );

  expect(fieldOptions.defaultWavelengthDithers).toEqual(expected);
});

test("an existing observation without GPP's options keeps its filter and FPU as they are, read-only", async () => {
  const window = buildWindow();
  window.structuredClone = (value) => JSON.parse(JSON.stringify(value));
  new (window.eval("ObservationForm"))(window.document.getElementById("form"), {
    observation: longSlit("OG515"),
    fieldOptions: await enumFieldOptions(window),
  });
  const { document } = window;

  expect(document.getElementById("centralWavelengthInput").hasAttribute("aria-invalid")).toBe(false);
  expect(document.getElementById("wavelengthDithersInput").placeholder).toBe("");
  expect(document.getElementById("filterSelect").disabled).toBe(true);
  expect(document.getElementById("fpuSelect").disabled).toBe(true);
});

test("an existing observation shows and sends the black body temperature GPP has", async () => {
  const window = buildWindow();
  window.structuredClone = (value) => JSON.parse(JSON.stringify(value));
  const form = new (window.eval("ObservationForm"))(window.document.getElementById("form"), {
    observation: {
      ...longSlit("OG515"),
      targetEnvironment: {
        firstScienceTarget: {
          sourceProfile: { point: { bandNormalized: { sed: { blackBodyTempK: 6000 } } } },
        },
      },
    },
    fieldOptions: await enumFieldOptions(window),
  });

  expect(window.document.getElementById("sedBlackBodyTempK").value).toBe("6000");
  expect(form.getData().get("sedBlackBodyTempK")).toBe("6000");
});

test("a new observation opens its black body at the temperature suggested", async () => {
  const { form } = await renderNewLongSlit();

  expect(form.getData().get("sedBlackBodyTempK")).toBe("10000");
});

/** An existing observation whose target has the given source profile. */
async function renderWithSourceProfile(sourceProfile) {
  const window = buildWindow();
  window.structuredClone = (value) => JSON.parse(JSON.stringify(value));
  const form = new (window.eval("ObservationForm"))(window.document.getElementById("form"), {
    observation: {
      ...longSlit("OG515"),
      targetEnvironment: { firstScienceTarget: { sourceProfile } },
    },
    fieldOptions: await enumFieldOptions(window),
  });
  return { window, form };
}

test("an SED GOATS has no editor for still lets the brightnesses reach GPP, which keeps the SED", async () => {
  const { window, form } = await renderWithSourceProfile({
    point: {
      bandNormalized: {
        sed: { stellarLibrary: "G2_V" },
        brightnesses: [{ band: "V", value: 12.3, units: "VEGA_MAGNITUDE" }],
      },
    },
  });
  const value = window.document.getElementById("brightnessValueInput0");
  value.value = "11.8";
  value.dispatchEvent(new window.Event("input", { bubbles: true }));
  const data = form.getData();

  expect(window.document.getElementById("notSupportedSourceProfileAccordion")).not.toBeNull();
  expect(data.get("sedProfileTypeSelect")).toBe("point");
  expect(data.has("sedTypeSelect")).toBe(false);
  expect(data.get("brightnessValueInput0")).toBe("11.8");
});

/** A black body source with V 12.3 and J 11.1, as GPP has it. */
const blackBodyWithBrightnesses = {
  point: {
    bandNormalized: {
      sed: { blackBodyTempK: 6000 },
      brightnesses: [
        { band: "V", value: 12.3, units: "VEGA_MAGNITUDE" },
        { band: "J", value: 11.1, units: "VEGA_MAGNITUDE" },
      ],
    },
  },
};

const sentBrightnesses = (data) =>
  [...data.keys()].filter((key) => key.startsWith("brightness"));

test("untouched brightnesses are not sent, so GPP keeps them and their errors", async () => {
  const { form } = await renderWithSourceProfile(blackBodyWithBrightnesses);
  const data = form.getData();

  expect(sentBrightnesses(data)).toEqual([]);
  expect(data.get("sedBlackBodyTempK")).toBe("6000");
});

test("brightnesses are sent once changed, all of them, and without a removed one", async () => {
  const { window, form } = await renderWithSourceProfile(blackBodyWithBrightnesses);
  const { document } = window;
  document.getElementById("brightnessValueInput1").closest('[data-role="brightness-col"]').remove();
  const data = form.getData();

  expect(sentBrightnesses(data)).toEqual([
    "brightnessBandSelect0",
    "brightnessValueInput0",
    "brightnessUnitsSelect0",
  ]);
  expect(data.get("brightnessValueInput0")).toBe("12.3");
});

test("a new observation sends the brightnesses added to it", async () => {
  const { form, fpu } = await renderNewLongSlit();
  // A new observation opens with one blank row to type into.
  fpu.ownerDocument.getElementById("brightnessValueInput0").value = "15";

  expect(form.getData().get("brightnessValueInput0")).toBe("15");
});

test("a profile GOATS cannot edit, such as a Gaussian source, sends no source profile", async () => {
  const { form } = await renderWithSourceProfile({
    gaussian: { fwhm: { arcseconds: 1 }, spectralDefinition: {} },
  });

  expect(form.getData().has("sedProfileTypeSelect")).toBe(false);
});

/** An existing long slit observation with the λ dithers GPP has, and its offsets. */
async function renderLongSlitWithDithers(nanometers) {
  const window = buildWindow();
  window.structuredClone = (value) => JSON.parse(JSON.stringify(value));
  const observation = longSlit("OG515");
  Object.assign(observation.observingMode.gmosNorthLongSlit, {
    wavelengthDithers: nanometers.map((value) => ({ nanometers: value })),
    defaultTelescopeConfigs: alongSlit([0, 15, -15]),
  });
  const form = new (window.eval("ObservationForm"))(window.document.getElementById("form"), {
    observation,
    fieldOptions: await enumFieldOptions(window),
  });
  return { window, form, dithers: window.document.getElementById("wavelengthDithersInput") };
}

test("an untouched update sends neither the λ dithers nor the spatial offsets, so GPP keeps them", async () => {
  const { form } = await renderLongSlitWithDithers([0, 8, -8]);
  const data = form.getData();

  expect(data.has("wavelengthDithersInput")).toBe(false);
  expect(data.has("spatialOffsets")).toBe(false);
});

test("the λ dithers are shown as GPP has them, not rounded", async () => {
  const { dithers } = await renderLongSlitWithDithers([0, 1.25, -1.25]);

  expect(dithers.value).toBe("0.0, 1.25, -1.25");
});

test("λ dithers typed again with the same numbers are not sent", async () => {
  const { form, dithers } = await renderLongSlitWithDithers([0, 8, -8]);

  typeIn(dithers, "0, 8, -8");

  expect(form.getData().has("wavelengthDithersInput")).toBe(false);
});

test("changed λ dithers are sent as typed", async () => {
  const { form, dithers } = await renderLongSlitWithDithers([0, 8, -8]);

  typeIn(dithers, "0, 1.25, -1.25");

  expect(form.getData().get("wavelengthDithersInput")).toBe("0, 1.25, -1.25");
});

test("cleared λ dithers are sent empty, so GPP goes back to its own", async () => {
  const { form, dithers } = await renderLongSlitWithDithers([0, 1.25, -1.25]);

  typeIn(dithers, "");

  expect(form.getData().get("wavelengthDithersInput")).toBe("");
});

test("a new long slit observation leaves the spatial offsets to GPP until they are changed", async () => {
  const { form, wavelength } = await renderNewLongSlit();
  expect(form.getData().has("spatialOffsets")).toBe(false);

  const document = wavelength.ownerDocument;
  const row = document.querySelectorAll("#spatial-offsets-list > div")[1];
  type(row.querySelectorAll("input")[1], "20");

  expect(JSON.parse(form.getData().get("spatialOffsets")).alongSlit[1].q.arcseconds).toBe(20);
});

/** A drawing of the form, by its label: its column and the line under it. */
function figure(document, labelText) {
  const label = [...document.querySelectorAll("div.form-label")].find(
    (div) => div.textContent === labelText,
  );
  const col = label?.closest('[class*="col-"]');
  return col && { col, svg: col.querySelector("svg.gpp-fig-svg"), note: col.lastElementChild.textContent };
}

/** Change a field as the user does, the event reaching the whole form. */
function change(control, value) {
  control.value = value;
  control.dispatchEvent(new control.ownerDocument.defaultView.Event("change", { bubbles: true }));
}

test("a new long slit observation shows where its spectrum falls on the CCDs, under its wavelengths", async () => {
  const { dithers } = await renderNewLongSlit();
  const coverage = figure(dithers.ownerDocument, "Coverage");

  expect(coverage.col.previousElementSibling).toBe(dithers.closest(".col-lg-6"));
  expect(coverage.svg.querySelectorAll(".gpp-cov-on")).toHaveLength(3 * 3);
  expect(coverage.note).toBe(
    "Observed: ≈520–1008 nm · CCD gaps covered · Second order above 720 nm",
  );
});

test("the second order is a thin line over the first", async () => {
  const { dithers } = await renderNewLongSlit();
  const { svg } = figure(dithers.ownerDocument, "Coverage");
  const heights = (selector) =>
    [...svg.querySelectorAll(selector)].map((bar) => Number(bar.getAttribute("height")));
  const bar = Math.min(...heights(".gpp-cov-on"));

  // Above 720 nm: the second and third CCDs of each dither.
  expect(heights(".gpp-cov-second")).toHaveLength(2 * 3);
  expect(heights(".gpp-cov-second").every((height) => height < bar)).toBe(true);
});

test("the axis marks the central λ", async () => {
  const { dithers } = await renderNewLongSlit();
  const { svg } = figure(dithers.ownerDocument, "Coverage");

  expect(svg.querySelector(".gpp-cov-center").textContent).toBe("Central wavelength: 764 nm");
});

test("both axes of the coverage are titled with their unit", async () => {
  const { dithers } = await renderNewLongSlit();
  const { col, svg } = figure(dithers.ownerDocument, "Coverage");
  const texts = [...svg.querySelectorAll("text")].map((text) => text.textContent);

  // The rows' over them, the wavelengths' under the axis.
  expect(col.querySelector(".gpp-cov-head").firstElementChild.textContent).toBe("λ dither (nm)");
  expect(texts).toContain("Wavelength (nm)");
  expect(texts).not.toContain("nm");
});

test("the coverage is drawn in a frame, between its label and its note", async () => {
  const { dithers } = await renderNewLongSlit();
  const { col, svg } = figure(dithers.ownerDocument, "Coverage");
  const frame = svg.closest(".gpp-figure-cov");

  expect(frame.previousElementSibling.textContent).toBe("Coverage");
  expect(frame.nextElementSibling).toBe(col.lastElementChild);
  expect(frame.firstElementChild.classList).toContain("gpp-cov-head");
});

test("the key over the coverage's rows names only the marks drawn", async () => {
  const { filter, wavelength } = await renderNewLongSlit();
  const keys = () =>
    [...figure(filter.ownerDocument, "Coverage").col.querySelectorAll(".gpp-cov-key")].map(
      (key) => key.textContent,
    );

  // In the frame, on the rows' title's line.
  const legend = figure(filter.ownerDocument, "Coverage").col.querySelector(".gpp-cov-legend");
  expect(legend.closest(".gpp-figure-cov")).not.toBeNull();
  expect(legend.previousElementSibling.textContent).toBe("λ dither (nm)");

  // With no filter, nothing is blocked; above 720 nm the second order falls.
  expect(keys()).toEqual(["Observed", "Second order", "Filter limits"]);

  // CaT blocks most of the CCDs, and its 780 nm cut-on keeps the second order off.
  change(filter, "CA_T");
  expect(keys()).toEqual(["Observed", "Blocked by filter", "Filter limits"]);

  // With no central λ, only the filter's bounds are drawn, and no rows to title.
  change(wavelength, "");
  expect(keys()).toEqual(["Filter limits"]);
  expect(legend.previousElementSibling.classList).toContain("invisible");
});

test("dashed lines mark the bounds of what the filter passes", async () => {
  const { filter } = await renderNewLongSlit();
  const bounds = () =>
    [...figure(filter.ownerDocument, "Coverage").svg.querySelectorAll(".gpp-cov-range")].map(
      (line) => Number(line.getAttribute("x1")),
    );
  const none = bounds();

  // CaT passes 780–933 nm, within no filter's 360–1030 nm.
  change(filter, "CA_T");
  const [from, to] = bounds();
  expect([none.length, from > none[0], to < none[1]]).toEqual([2, true, true]);
});

test("the filter's limits cross over the bars, which are grey only where it blocks", async () => {
  const { filter } = await renderNewLongSlit();
  change(filter, "CA_T");
  const { svg } = figure(filter.ownerDocument, "Coverage");
  const marks = [...svg.children];
  const span = (bar) => {
    const from = Number(bar.getAttribute("x"));
    return [Number(bar.getAttribute("y")), from, from + Number(bar.getAttribute("width"))];
  };
  const overlaps = ([y1, a, b], [y2, c, d]) => y1 === y2 && a < d && c < b;
  const bars = [...svg.querySelectorAll(".gpp-cov-on")];

  // Drawn after every bar, so over them.
  const lastBar = Math.max(...bars.map((bar) => marks.indexOf(bar)));
  expect(marks.indexOf(svg.querySelector(".gpp-cov-range"))).toBeGreaterThan(lastBar);
  const greyUnderLit = [...svg.querySelectorAll(".gpp-cov-off")].some((grey) =>
    bars.some((bar) => overlaps(span(grey), span(bar))),
  );
  expect(greyUnderLit).toBe(false);
});

test("the coverage follows the filter, the central λ and the dithers", async () => {
  const { filter, wavelength, dithers } = await renderNewLongSlit();
  const note = () => figure(filter.ownerDocument, "Coverage").note;

  change(filter, "CA_T");
  expect(note()).toBe("Observed: ≈780–933 nm · CCD gaps covered");

  // Undithered, the first CCD ends at 778 nm and the second starts at 783.
  change(dithers, "0");
  expect(note()).toBe("Observed: ≈783–933 nm · Uncovered CCD gaps remain");

  // Cleared, the drawing stays, with the filter's bounds and no spectrum.
  change(wavelength, "");
  const { svg } = figure(filter.ownerDocument, "Coverage");
  expect(note()).toBe("Enter a central wavelength to preview spectral coverage.");
  expect([svg.querySelector(".gpp-cov-on"), svg.querySelectorAll(".gpp-cov-range").length]).toEqual([
    null,
    2,
  ]);

  // Far below what the CCDs can reach of the axis, it stays too.
  change(wavelength, "100");
  expect(figure(filter.ownerDocument, "Coverage").svg).not.toBeNull();
});

test("an existing observation shows no coverage, as GOATS does not know what its filter passes", async () => {
  const document = await renderExistingLongSlit("OG515");

  expect(figure(document, "Coverage")).toBeUndefined();
});

test("a long slit observation shows its slit on the sky, beside the position angle", async () => {
  const document = await renderExistingLongSlit();
  const sky = figure(document, "On the sky");
  const angle = document.getElementById("posAngleConstraintAngleInput");

  expect(sky.col.previousElementSibling.contains(angle)).toBe(true);
  // Alone on a line: the pair is one row in a full-width column of the section.
  const pair = sky.col.parentElement;
  expect(pair.classList.contains("row")).toBe(true);
  expect(pair.parentElement.classList.contains("col-12")).toBe(true);
  expect(pair.parentElement.parentElement.classList.contains("row")).toBe(true);
  expect(sky.svg.querySelectorAll(".gpp-sky-dot")).toHaveLength(3);

  change(document.getElementById("posAngleConstraintModeSelect"), "FIXED");
  change(angle, "30");
  expect(figure(document, "On the sky").svg.querySelector("[transform]").getAttribute("transform"))
    .toBe("rotate(-30 100 100)");
});

test("the slit on the sky is faint while its angle is left to when it is observed", async () => {
  const document = await renderExistingLongSlit();

  change(document.getElementById("posAngleConstraintModeSelect"), "AVERAGE_PARALLACTIC");
  const sky = figure(document, "On the sky");

  expect(sky.svg.querySelector(".gpp-sky-slit").classList.contains("gpp-sky-free")).toBe(true);
  expect(sky.note).toBe("The angle is set when observing.");
});

test("the sky shows a dot for each spatial offset, added or removed", async () => {
  const document = await renderExistingLongSlit();
  const list = document.getElementById("spatial-offsets-list");
  const add = [...list.parentElement.querySelectorAll("button")].find((b) =>
    b.textContent.includes("Add"),
  );
  const dots = () => figure(document, "On the sky").svg.querySelectorAll(".gpp-sky-dot");

  add.click();
  await new Promise((resolve) => setTimeout(resolve));

  expect(dots()).toHaveLength(4);
});

/** An existing imaging observation of a sidereal target, at GMOS `site`. */
async function renderImagingSky(site = "North") {
  const window = buildWindow();
  new (window.eval("ObservationForm"))(window.document.getElementById("form"), {
    observation: {
      id: "o-1",
      priority: "MEDIUM",
      schedulingConstraints: { tooActivation: "NONE", schedulingMode: "UNCONSTRAINED" },
      program: { allocations: [], timeCharge: [] },
      targetEnvironment: {
        firstScienceTarget: {
          sidereal: { ra: { hms: "10:00:00.000" }, dec: { dms: "+20:00:00.00" } },
          sourceProfile: {
            point: { bandNormalized: { sed: { blackBodyTempK: 6000 }, brightnesses: [] } },
          },
        },
      },
      observingMode: {
        instrument: `GMOS_${site.toUpperCase()}`,
        mode: `GMOS_${site.toUpperCase()}_IMAGING`,
        [`gmos${site}Imaging`]: { filters: [{ filter: "G_PRIME" }, { filter: "R_PRIME" }] },
      },
    },
    fieldOptions: await enumFieldOptions(window),
  });
  return window.document;
}

/** The gap strips of the sky, as their centre and width in its drawing's pixels. */
const gaps = (document) =>
  [...figure(document, "On the sky").svg.querySelectorAll(".gpp-sky-gap")].map((rect) => {
    const width = Number(rect.getAttribute("width"));
    return { width, centre: Number(rect.getAttribute("x")) + width / 2 };
  });

test("an imaging observation shows its field on the sky, beside the position angle", async () => {
  const document = await renderImagingSky();
  const sky = figure(document, "On the sky");
  const angle = document.getElementById("posAngleConstraintAngleInput");

  expect(sky.col.previousElementSibling.contains(angle)).toBe(true);
  // Alone on a line: the pair is one row in a full-width column of the section.
  const pair = sky.col.parentElement;
  expect(pair.classList.contains("row")).toBe(true);
  expect(pair.parentElement.classList.contains("col-12")).toBe(true);
  expect(pair.parentElement.parentElement.classList.contains("row")).toBe(true);
  expect(sky.svg.querySelectorAll(".gpp-sky-gap")).toHaveLength(2);
  expect(sky.svg.querySelectorAll("rect.gpp-sky-field")).toHaveLength(1);

  change(document.getElementById("posAngleConstraintModeSelect"), "FIXED");
  change(angle, "30");
  expect(figure(document, "On the sky").svg.querySelector("[transform]").getAttribute("transform"))
    .toBe("rotate(-30 100 100)");
});

test("a new imaging ToO has the Instrument and the Filter on a row, then the angle and the sky on their own", async () => {
  const { window } = await newImagingToO();
  const document = window.document;
  const instrument = document.getElementById("instrumentInput").closest('[class*="col-"]');
  const sky = figure(document, "On the sky");
  const angle = document.getElementById("posAngleConstraintAngleInput");
  const filter = [...document.querySelectorAll("label.form-label")].find(
    (label) => label.textContent.trim() === "Filter",
  );

  expect(instrument.classList.contains("col-12")).toBe(false);
  expect(instrument.nextElementSibling.contains(filter)).toBe(true);
  expect(instrument.classList.contains("col-md-6")).toBe(true);
  expect(instrument.nextElementSibling.classList.contains("col-md-6")).toBe(true);
  const pair = sky.col.parentElement;
  expect(pair.parentElement.classList.contains("col-12")).toBe(true);
  expect(pair.contains(angle)).toBe(true);
  expect(instrument.compareDocumentPosition(pair) & window.Node.DOCUMENT_POSITION_FOLLOWING)
    .toBeTruthy();
});

test("the gaps on the sky are at least 2 px wide and centred on GMOS North's and South's CCD gaps", async () => {
  const north = gaps(await renderImagingSky("North"));
  const south = gaps(await renderImagingSky("South"));
  const scale = 84 / (165 * Math.SQRT2 * 1.05 + 1);

  for (const [drawn, { chip, gap, pixelScale }] of [
    [north, { chip: 2048, gap: 67, pixelScale: 0.0807 }],
    [south, { chip: 2048, gap: 61, pixelScale: 0.08 }],
  ]) {
    const centre = ((chip * pixelScale) / 2 + (gap * pixelScale) / 2) * scale;
    expect(drawn[0].width).toBeCloseTo(Math.max(2, gap * pixelScale * scale), 5);
    expect(drawn[1].width).toBeCloseTo(drawn[0].width, 5);
    expect(drawn[1].centre).toBeCloseTo(100 + centre, 5);
    expect(drawn[0].centre).toBeCloseTo(100 - centre, 5);
  }
  expect(north[1].centre).not.toBeCloseTo(south[1].centre, 3);
});

test("the sky image of an imaging observation spans its whole field, turned or not", async () => {
  const document = await renderImagingSky();
  const fov = Number(
    new URL(document.querySelector(".gpp-sky-photo").getAttribute("src")).searchParams.get("fov"),
  );

  // The field's diagonal is 466 arcseconds, 0.13 degrees.
  expect(fov).toBeGreaterThan(0.13);
  expect(fov).toBeLessThan(0.17);
});

test("a spiral of imaging offsets is drawn as a circle of its size", async () => {
  const document = await renderImagingSky();
  const select = document.getElementById("offset-variant-offsets");
  change(select, "spiral");
  change(document.getElementById("offset-variant-spiral-size"), "6");

  const svg = figure(document, "On the sky").svg;
  const scale = 84 / (165 * Math.SQRT2 * 1.05 + 1);
  const circle = [...svg.querySelectorAll("circle.gpp-fig-axis")][0];
  expect(Number(circle.getAttribute("r"))).toBeCloseTo(6 * scale, 5);
  expect(svg.querySelectorAll(".gpp-sky-dot")).toHaveLength(1);
});

test("explicit imaging offsets are drawn as a dot each", async () => {
  const document = await renderImagingSky();
  change(document.getElementById("offset-variant-offsets"), "explicit");
  const dots = () => figure(document, "On the sky").svg.querySelectorAll(".gpp-sky-dot");
  const before = dots().length;
  const add = [...document.getElementById("offset-variant-explicit-block").querySelectorAll("button")]
    .find((button) => button.textContent.includes("Add"));
  add.click();
  await new Promise((resolve) => setTimeout(resolve));

  expect(dots()).toHaveLength(before + 1);
});

test("the field of a ToO is faint while its angle is left to when it is observed", async () => {
  const window = buildWindow();
  window.structuredClone = (value) => JSON.parse(JSON.stringify(value));
  const model = new (window.eval("GPPModel"))({ api: { get: async () => ENUMS } });
  await model.fetchEnums();
  const { observation, fieldOptions } = model.buildConfigurationObservation(
    imagingConfiguration(),
    { spectroscopy: [], imaging: [] },
  );
  new (window.eval("ObservationForm"))(window.document.getElementById("form"), {
    observation,
    mode: "too",
    fieldOptions: { ...model.enumFieldOptions(), ...fieldOptions },
  });
  const sky = figure(window.document, "On the sky");

  expect(sky.svg.querySelector(".gpp-sky-gap").classList.contains("gpp-sky-free")).toBe(true);
  expect(sky.note).toBe("The angle is set when observing.");
});

test("the sky is drawn over the target's image, from the survey Aladin shows", async () => {
  const document = await renderExistingLongSlit();
  const src = new URL(document.querySelector(".gpp-sky-photo").getAttribute("src"));

  expect(src.origin + src.pathname).toBe(
    "https://alasky.cds.unistra.fr/hips-image-services/hips2fits",
  );
  expect(Object.fromEntries(src.searchParams)).toMatchObject({
    hips: "CDS/P/DSS2/color",
    ra: "150.000000",
    dec: "20.000000",
  });
});

test("the sky image follows the target's coordinates as they are changed", async () => {
  const document = await renderExistingLongSlit();
  const ra = () =>
    new URL(document.querySelector(".gpp-sky-photo").getAttribute("src")).searchParams.get("ra");

  change(document.getElementById("rightAscensionInput"), "11:00:00.000");

  expect(ra()).toBe("165.000000");
});

test("a new long slit observation leaves its position angle unconstrained, as GPP does", async () => {
  const { wavelength } = await renderNewLongSlit();
  const document = wavelength.ownerDocument;
  const mode = document.getElementById("posAngleConstraintModeSelect");

  expect(mode.selectedOptions[0].textContent).toBe("Unconstrained");
  expect(figure(document, "On the sky").note).toBe("The angle is set when observing.");
});

/** A position angle editor in the given mode, at the given angle. */
function renderPosAngle(mode, degrees) {
  const window = buildWindow();
  const parent = window.document.getElementById("form");
  new (window.eval("PosAngleEditor"))(parent, {
    meta: window.eval("POS_ANGLE_FIELD"),
    data: { mode, angle: { degrees } },
  });
  return {
    angle: window.document.getElementById("posAngleConstraintAngleInput"),
    hint: () => parent.querySelector(".form-text")?.textContent,
  };
}

test("a negative angle can be typed, and is wrapped into 0–360 once entered", () => {
  const { angle } = renderPosAngle("FIXED", 0);

  for (const typed of ["-", "-1", "-15"]) typeIn(angle, typed);
  expect(angle.value).toBe("-15");

  change(angle, angle.value);
  expect(angle.value).toBe("345");
});

test("an angle allowed to flip says the angle flipped, a negative one too", () => {
  const { angle, hint } = renderPosAngle("ALLOW_FLIP", 30);

  expect(hint()).toBe("Flipped to 210.00°");

  typeIn(angle, "-200");
  expect(hint()).toBe("Flipped to 340.00°");
});

test("a new long slit observation lists what each filter passes and each slit resolves, once opened", async () => {
  const { filter, fpu } = await renderNewLongSlit();
  const opened = (select) => {
    select.tomselect.refreshOptions(true);
    const options = [...select.tomselect.dropdown_content.querySelectorAll(".option")];
    select.tomselect.close();
    return options.map((option) =>
      [...option.querySelectorAll("span")].map((span) => span.textContent),
    );
  };

  expect(opened(filter)).toEqual([
    ["None", "360–1030 nm"],
    ["GG455", "460–1030 nm"],
    ["CaT", "780–933 nm"],
    ["RG780", "780–1030 nm"],
  ]);
  expect(opened(fpu).slice(1)).toEqual([
    ["Longslit 0.50 arcsec", "λ/Δλ 1918"],
    ["Longslit 1.00 arcsec", "λ/Δλ 959"],
  ]);
  expect(filter.tomselect.control.querySelector(".item").textContent).toBe("None");
});

test("the slit is outlined once checked until one is chosen, drawn as it is with Tom Select", async () => {
  const { form, fpu } = await renderNewLongSlit();
  const outlined = () => fpu.tomselect.wrapper.classList.contains("border-danger");

  expect(outlined()).toBe(false);
  form.checkRequired();
  expect(outlined()).toBe(true);

  fpu.tomselect.setValue("LONG_SLIT_1_00");

  expect(outlined()).toBe(false);
});

/** A controller whose form leaves `missing` empty, and what it sends and shows. */
function controllerMissing(missing) {
  const window = buildWindow();
  const callbacks = {};
  const result = { sent: false, shown: [] };
  const send = async () => ((result.sent = true), {});
  const model = { updateOnGppNormalObservation: send, createTooObservation: send };
  const view = {
    bindCallback: (name, handler) => (callbacks[name] = handler),
    render: (command) =>
      ({ getFormData: new window.FormData(), checkRequired: missing })[command],
  };
  const modal = { show: (options) => result.shown.push(options) };
  new (window.eval("GPPController"))(model, view, { modal });
  return { callbacks, result };
}

/** The texts of a modal, without its markup. */
const textsOf = (html) =>
  [...new JSDOM(html).window.document.querySelectorAll("span, p, li")]
    .map((element) => element.textContent.trim())
    .filter(Boolean);

test("Update with required fields empty sends nothing and lists them", async () => {
  const { callbacks, result } = controllerMissing(["Central λ", "Exposure Time"]);

  await callbacks.updateObservation();

  expect(result.sent).toBe(false);
  expect(textsOf(result.shown[0].title)).toContain("Missing required fields");
  expect(textsOf(result.shown[0].body)).toEqual([
    "Fill in the following fields, then update the observation again:",
    "Central λ",
    "Exposure Time",
  ]);
});

test("Create with a required field empty sends nothing and names it", async () => {
  const { callbacks, result } = controllerMissing(["FPU"]);

  await callbacks.createAndSaveTooObservation();

  expect(result.sent).toBe(false);
  expect(textsOf(result.shown[0].body)).toEqual([
    "Fill in the following field, then create the observation again:",
    "FPU",
  ]);
});

/**
 * An existing R400 long slit observation, with OG515 and the 1.0″ slit at 764 nm,
 * given what the observatory offers with its grating, as the controller does.
 */
async function renderExistingWithOptions({
  filter = "OG515",
  nanometers = 764,
  grating = "R400_G5310",
  options = configOptions(),
} = {}) {
  const window = buildWindow();
  window.structuredClone = (value) => JSON.parse(JSON.stringify(value));
  const model = new (window.eval("GPPModel"))({ api: { get: async () => ENUMS } });
  await model.fetchEnums();
  const observation = longSlit(filter);
  Object.assign(observation.observingMode.gmosNorthLongSlit, {
    grating,
    fpu: "LONG_SLIT_1_00",
    centralWavelength: { nanometers },
  });
  const form = new (window.eval("ObservationForm"))(window.document.getElementById("form"), {
    observation,
    fieldOptions: {
      ...model.enumFieldOptions(),
      ...model.longSlitFieldOptions("gmosNorthLongSlit", grating, options),
    },
  });
  const byId = (id) => window.document.getElementById(id);
  return {
    form,
    document: window.document,
    fpu: byId("fpuSelect"),
    filter: byId("filterSelect"),
    wavelength: byId("centralWavelengthInput"),
  };
}

/** What a dropdown drawn with Tom Select lists, in its order. */
const listed = (select) =>
  Object.values(select.tomselect.options)
    .sort((a, b) => a.$order - b.$order)
    .map((option) => option.text);

test("an existing long slit observation offers what a new one with its grating does", async () => {
  const { document, fpu, filter } = await renderExistingWithOptions();

  expect(listed(filter)).toEqual(["None", "OG515", "GG455"]);
  expect(listed(fpu)).toEqual(["Longslit 0.50 arcsec", "Longslit 1.00 arcsec"]);
  expect([shown(fpu), shown(filter)]).toEqual(["Longslit 1.00 arcsec", "OG515"]);
  expect(figure(document, "Coverage").note).toBe(
    "Observed: ≈520–1008 nm · CCD gaps covered",
  );
});

/** The note above the form, when there is one. */
const notice = (document) =>
  document.querySelector("#form form > .col-12 .alert")?.textContent.trim();

test("without GPP's options, the filter and FPU keep their values, read-only, and the form says so", async () => {
  const { form, document, fpu, filter } = await renderExistingWithOptions({
    filter: "R_PRIME",
    options: { spectroscopy: [] },
  });

  // Named as GOATS names them, rather than offering choices GPP may refuse.
  expect([filter.disabled, filter.selectedOptions[0].textContent]).toEqual([true, "r"]);
  expect([fpu.disabled, fpu.selectedOptions[0].textContent]).toEqual([true, "Longslit 1.00 arcsec"]);
  expect(notice(document)).toBe(
    "Could not load the choices GPP offers for Filter and FPU, so they cannot be changed. Reload the page to try again.",
  );
  expect(form.missingChoices).toEqual(["Filter", "FPU"]);
});

test("a field whose enum GPP did not serve keeps its value, read-only, and the notice names it", async () => {
  const window = buildWindow();
  window.structuredClone = (value) => JSON.parse(JSON.stringify(value));
  const { priority, ...served } = ENUMS;
  const model = new (window.eval("GPPModel"))({ api: { get: async () => served } });
  await model.fetchEnums();
  new (window.eval("ObservationForm"))(window.document.getElementById("form"), {
    observation: observationIn("GMOS_NORTH_IFU", { priority: "HIGH" }),
    fieldOptions: model.enumFieldOptions(),
  });
  const { document } = window;
  const select = document.getElementById("prioritySelect");

  expect([select.disabled, select.selectedOptions[0].textContent]).toEqual([true, "High"]);
  expect(notice(document)).toBe(
    "Could not load the choices GPP offers for Priority, so it cannot be changed. Reload the page to try again.",
  );
});

test("without the bands and units GPP accepts, the brightnesses keep theirs, read-only", async () => {
  const window = buildWindow();
  window.structuredClone = (value) => JSON.parse(JSON.stringify(value));
  const { band, ...served } = ENUMS;
  const model = new (window.eval("GPPModel"))({ api: { get: async () => served } });
  await model.fetchEnums();
  new (window.eval("ObservationForm"))(window.document.getElementById("form"), {
    observation: observationIn("GMOS_NORTH_IFU", {
      targetEnvironment: {
        firstScienceTarget: {
          sourceProfile: {
            point: {
              bandNormalized: { brightnesses: [{ band: "V", value: 12.3, units: "VEGA_MAGNITUDE" }] },
            },
          },
        },
      },
    }),
    fieldOptions: model.enumFieldOptions(),
  });
  const { document } = window;
  const bandSelect = document.getElementById("brightnessBandSelect0");

  expect([bandSelect.disabled, bandSelect.value]).toEqual([true, "V"]);
  expect(notice(document)).toContain("for Brightnesses, so it cannot be changed");
});

test("a new observation missing GPP's options says it cannot be created", async () => {
  const window = buildWindow();
  window.structuredClone = (value) => JSON.parse(JSON.stringify(value));
  const model = new (window.eval("GPPModel"))({ api: { get: async () => ENUMS } });
  await model.fetchEnums();
  const { observation, fieldOptions } = model.buildConfigurationObservation(
    longSlitConfiguration(),
    { spectroscopy: [], imaging: [] },
  );
  const form = new (window.eval("ObservationForm"))(window.document.getElementById("form"), {
    observation,
    mode: "too",
    fieldOptions: { ...model.enumFieldOptions(), ...fieldOptions },
  });

  expect(form.missingChoices).toEqual(["Filter", "FPU"]);
  expect(notice(window.document)).toBe(
    "Could not load the choices GPP offers for Filter and FPU, so the observation cannot be created. Reload the page to try again.",
  );
});

test("a ToO configuration whose form misses GPP's options keeps Create off", async () => {
  const window = buildWindow();
  const renders = [];
  const callbacks = {};
  const model = {
    getTooConfiguration: () => longSlitConfiguration(),
    fetchConfigOptions: async () => ({ spectroscopy: [], imaging: [] }),
    buildConfigurationObservation: () => ({ observation: {}, fieldOptions: {} }),
    enumFieldOptions: () => ({}),
  };
  const view = {
    bindCallback: (name, handler) => (callbacks[name] = handler),
    render: (command) => {
      renders.push(command);
      // The view tells whether the form can be created.
      return command === "updateTooConfiguration" ? false : undefined;
    },
  };
  new (window.eval("GPPController"))(model, view, {});

  await callbacks.selectTooConfiguration({ configurationId: "cr-1" });

  expect(renders).toContain("disableTooButtons");
  expect(renders).not.toContain("enableTooButtons");
});

test("with the B1200, which GPP offers in long slit with no filter only, None is the one filter", async () => {
  const b1200 = {
    spectroscopy: [
      configOption("LONG_SLIT_0_50", null, "B1200_G5301"),
      configOption("LONG_SLIT_1_00", null, "B1200_G5301"),
    ],
    imaging: [],
  };
  const { filter } = await renderExistingWithOptions({
    filter: null,
    grating: "B1200_G5301",
    options: b1200,
  });
  const { fieldOptions } = new (buildWindow().eval("GPPModel"))({ api: {} })
    .buildConfigurationObservation(
      { configuration: { observingMode: { gmosNorthLongSlit: { grating: "B1200_G5301" } } } },
      b1200,
    );

  expect(listed(filter)).toEqual(["None"]);
  expect(fieldOptions.filter).toEqual([{ value: "", labelText: "None" }]);
});

test("an existing observation sends its filter and FPU only once changed, and None clears the filter", async () => {
  const { form, fpu, filter } = await renderExistingWithOptions();

  expect(form.getData().has("filterSelect")).toBe(false);
  expect(form.getData().has("fpuSelect")).toBe(false);

  pick(fpu, "LONG_SLIT_0_50");
  pick(filter, "");
  const data = form.getData();

  expect(data.get("fpuSelect")).toBe("LONG_SLIT_0_50");
  expect(data.get("filterSelect")).toBe("");
});

test("another filter keeps an existing observation's wavelength, outlined when it does not pass it", async () => {
  const { filter, wavelength } = await renderExistingWithOptions({
    filter: "GG455",
    nanometers: 500,
  });
  expect(wavelength.getAttribute("aria-invalid")).toBe("false");

  // OG515 passes from 520 nm, and recommends 764.
  change(filter, "OG515");

  expect(wavelength.value).toBe("500");
  expect(wavelength.getAttribute("aria-invalid")).toBe("true");
});

/**
 * A controller whose model keeps each request for GPP's configuration options
 * waiting until `answer(i)` gives the i-th one its answer.
 */
function controllerWithPendingOptions() {
  const window = buildWindow();
  const renders = [];
  const callbacks = {};
  const answers = [];
  const observations = {
    "o-1": longSlit("OG515"),
    "o-2": { id: "o-2", observingMode: { mode: "GMOS_NORTH_IMAGING" } },
  };
  const model = {
    getNormalObservation: (id) => observations[id],
    getTooConfiguration: () => longSlitConfiguration(),
    enumFieldOptions: () => ({ priority: [] }),
    fetchConfigOptions: (instrument) =>
      new Promise((resolve) => answers.push(() => resolve({ instrument }))),
    longSlitFieldOptions: (key, grating, options) => ({ fpu: [key, grating, options.instrument] }),
    buildConfigurationObservation: () => ({ observation: { id: "too" }, fieldOptions: {} }),
    getProgram: () => {},
    fetchObservations: async () => true,
    fetchTooConfigurations: async () => {},
  };
  const view = {
    bindCallback: (name, handler) => (callbacks[name] = handler),
    render: (command, parameter) => renders.push([command, parameter]),
  };
  new (window.eval("GPPController"))(model, view, {});
  const answer = async (i) => {
    answers[i]();
    await new Promise((resolve) => setTimeout(resolve));
  };
  // The forms shown and the ToO buttons set, in order.
  const shown = () =>
    renders
      .map(([name]) => name)
      .filter((name) => /^update(NormalObservation|TooConfiguration)$|TooButtons$/.test(name));
  return { callbacks, renders, answer, shown };
}

test("picking an existing long slit observation loads what GPP offers with its grating first", async () => {
  const { callbacks, renders, answer } = controllerWithPendingOptions();
  const formsShown = () => renders.filter(([name]) => name === "updateNormalObservation");

  callbacks.selectNormalObservation({ observationId: "o-1" });
  expect(renders.at(-1)).toEqual(["observationFormLoading", "Loading the observation..."]);
  await answer(0);

  expect(formsShown().map(([, { fieldOptions }]) => fieldOptions)).toEqual([
    { priority: [], fpu: ["gmosNorthLongSlit", "R400_G5310", "GMOS_NORTH"] },
  ]);

  // Picking another while the options are on their way shows that one alone.
  callbacks.selectNormalObservation({ observationId: "o-1" });
  callbacks.selectNormalObservation({ observationId: "o-2" });
  await answer(1);

  expect(formsShown().map(([, { observation }]) => observation.id)).toEqual(["o-1", "o-2"]);
});

test("a ToO configuration picked while an observation's options are on their way keeps its form", async () => {
  const { callbacks, answer, shown } = controllerWithPendingOptions();

  callbacks.selectNormalObservation({ observationId: "o-1" });
  callbacks.selectTooConfiguration({ configurationId: "cr-1" });
  await answer(1);
  await answer(0);

  expect(shown()).toEqual(["disableTooButtons", "updateTooConfiguration", "enableTooButtons"]);
});

test("another program picked while an observation's options are on their way leaves no form", async () => {
  const { callbacks, answer, shown } = controllerWithPendingOptions();

  callbacks.selectNormalObservation({ observationId: "o-1" });
  await callbacks.selectProgram({ programId: "p-2" });
  await answer(0);

  expect(shown()).toEqual([]);
});

test("an observation picked while a ToO configuration's options are on their way keeps its form", async () => {
  const { callbacks, answer, shown } = controllerWithPendingOptions();

  callbacks.selectTooConfiguration({ configurationId: "cr-1" });
  callbacks.selectNormalObservation({ observationId: "o-2" });
  await answer(0);

  // Create stays off, as the panel left it on picking the observation.
  expect(shown()).toEqual(["disableTooButtons", "updateNormalObservation"]);
});

const SN = (value, nm = 500) => ({ signalToNoise: { value, at: { nanometers: nm } } });
const TC = (seconds, count, nm = 600) => ({
  timeAndCount: { time: { seconds }, count, at: { nanometers: nm } },
});

/** A new imaging ToO form of `site`, as the configuration opens it. */
async function newImagingToO(site = "North") {
  const window = buildWindow();
  window.structuredClone = (value) => JSON.parse(JSON.stringify(value));
  const model = new (window.eval("GPPModel"))({ api: { get: async () => ENUMS } });
  await model.fetchEnums();
  const { observation, fieldOptions } = model.buildConfigurationObservation(
    imagingConfiguration(site),
    { spectroscopy: [], imaging: [] },
  );
  const form = new (window.eval("ObservationForm"))(window.document.getElementById("form"), {
    observation,
    mode: "too",
    fieldOptions: { ...model.enumFieldOptions(), ...fieldOptions },
  });
  return { window, form };
}

/** An existing imaging observation whose filters carry `exposures`. */
async function existingImaging(exposures, { site = "North", readOnly = false } = {}) {
  const window = buildWindow();
  window.structuredClone = (value) => JSON.parse(JSON.stringify(value));
  const filters = ["G_PRIME", "R_PRIME_RG610", "I_PRIME"];
  const observation = observationIn(`GMOS_${site.toUpperCase()}_IMAGING`, {
    instrument: `GMOS_${site.toUpperCase()}`,
    observingMode: {
      mode: `GMOS_${site.toUpperCase()}_IMAGING`,
      [`gmos${site}Imaging`]: {
        filters: exposures.map((exposureTimeMode, i) => ({
          filter: site === "South" && i === 0 ? "U_PRIME" : filters[i],
          exposureTimeMode,
        })),
      },
    },
  });
  const form = new (window.eval("ObservationForm"))(window.document.getElementById("form"), {
    observation,
    mode: "normal",
    readOnly,
    fieldOptions: await enumFieldOptions(window),
  });
  return { window, form };
}

const imagingFilters = (form) => {
  const raw = form.getData().get("imagingFilters");
  return raw === null ? null : JSON.parse(raw);
};
const panelOf = (window, key) =>
  window.document.querySelector(`[data-exposure="${key}"]`);
const fieldOf = (panel, name) => panel.querySelector(`[data-field="${name}"]`);
const tabsOf = (window) =>
  [...window.document.querySelectorAll(".nav-tabs .nav-link")].filter(
    (tab) => !tab.closest(".d-none"),
  );
const boxOf = (window) => window.document.getElementById("exposure-different");
const visible = (el) => !el.closest(".d-none");
const toggle = (box, checked) => {
  box.checked = checked;
  box.dispatchEvent(new box.ownerDocument.defaultView.Event("change", { bubbles: true }));
};

test.each(["North", "South"])(
  "a new %s imaging ToO shows its filters by name, one exposure for all, and sends it for each",
  async (site) => {
    const { window, form } = await newImagingToO(site);

    const names = window.document.getElementById("imagingFilterNamesInput");
    expect(names.value).toBe("g\u2002\u00b7\u2002r");
    expect(names.disabled).toBe(true);
    expect(form.getData().has("imagingFilterNamesInput")).toBe(false);
    // One tab names them all while they share the exposure.
    expect(tabsOf(window).map((t) => t.textContent)).toEqual(["g\u2002\u00b7\u2002r"]);
    expect(tabsOf(window)[0].classList.contains("active")).toBe(true);
    expect(window.document.getElementById("filter-selector")).toBeNull();
    expect(boxOf(window).checked).toBe(false);
    expect(boxOf(window).labels[0].textContent).toBe("Different exposure per filter");
    expect(boxOf(window).hasAttribute("name")).toBe(false);

    change(fieldOf(panelOf(window, "general"), "exposureTimeInput"), "30");
    change(fieldOf(panelOf(window, "general"), "numExposuresInput"), "4");
    change(fieldOf(panelOf(window, "general"), "countWavelengthInput"), "650");

    const data = form.getData();
    ["exposureModeSelect", "snInput", "exposureTimeInput", "numExposuresInput"].forEach((name) =>
      expect(data.has(name)).toBe(false),
    );
    const sent = imagingFilters(form);
    expect(sent.map((f) => f.filter)).toHaveLength(2);
    expect(sent[0]).toMatchObject({
      exposureModeSelect: "Time & Count",
      exposureTimeInput: "30",
      numExposuresInput: "4",
      countWavelengthInput: "650",
    });
    expect(sent[1]).toEqual({ ...sent[0], filter: sent[1].filter });
  },
);

test("checking the box gives each filter a tab seeded from the general exposure, each sent as it is", async () => {
  const { window, form } = await newImagingToO();
  const general = panelOf(window, "general");
  change(fieldOf(general, "exposureTimeInput"), "30");
  change(fieldOf(general, "numExposuresInput"), "4");
  change(fieldOf(general, "countWavelengthInput"), "650");

  toggle(boxOf(window), true);

  expect(tabsOf(window).map((t) => t.textContent)).toEqual(["g", "r"]);
  expect(tabsOf(window).map((t) => t.classList.contains("active"))).toEqual([true, false]);
  expect(visible(general)).toBe(false);
  expect(visible(panelOf(window, "0"))).toBe(true);
  expect(visible(panelOf(window, "1"))).toBe(false);
  expect(fieldOf(panelOf(window, "0"), "exposureTimeInput").value).toBe("30");

  // The second filter takes its own mode; the first keeps the general values.
  tabsOf(window)[1].click();
  expect(visible(panelOf(window, "1"))).toBe(true);
  expect(visible(panelOf(window, "0"))).toBe(false);
  change(fieldOf(panelOf(window, "1"), "exposureModeSelect"), "Signal / Noise");
  change(fieldOf(panelOf(window, "1"), "snInput"), "80");
  change(fieldOf(panelOf(window, "1"), "snWavelengthInput"), "510");

  const sent = imagingFilters(form);
  expect(sent[0]).toMatchObject({ exposureModeSelect: "Time & Count", exposureTimeInput: "30" });
  expect(sent[1]).toMatchObject({
    exposureModeSelect: "Signal / Noise",
    snInput: "80",
    snWavelengthInput: "510",
  });
});

test("unchecking keeps the edited values, sends the general for all, and re-checking restores the edited filter", async () => {
  const { window, form } = await newImagingToO("South");
  const general = panelOf(window, "general");
  change(fieldOf(general, "exposureTimeInput"), "30");
  change(fieldOf(general, "numExposuresInput"), "4");
  change(fieldOf(general, "countWavelengthInput"), "650");
  toggle(boxOf(window), true);
  tabsOf(window)[0].click();
  change(fieldOf(panelOf(window, "0"), "exposureTimeInput"), "99");

  toggle(boxOf(window), false);

  expect(visible(general)).toBe(true);
  expect(visible(panelOf(window, "0"))).toBe(false);
  expect(imagingFilters(form).map((f) => f.exposureTimeInput)).toEqual(["30", "30"]);

  // The general changes; the edited filter keeps its own, the untouched follows.
  change(fieldOf(general, "exposureTimeInput"), "45");
  toggle(boxOf(window), true);
  expect(fieldOf(panelOf(window, "0"), "exposureTimeInput").value).toBe("99");
  expect(fieldOf(panelOf(window, "1"), "exposureTimeInput").value).toBe("45");
  expect(imagingFilters(form).map((f) => f.exposureTimeInput)).toEqual(["99", "45"]);
});

test("a single filter has no checkbox and one tab with its name, and its exposure is the general one", async () => {
  const { window, form } = await existingImaging([SN(100)], { site: "South" });

  expect(window.document.getElementById("imagingFilterNamesInput").value).toBe("u");
  expect(boxOf(window)).toBeNull();
  expect(tabsOf(window).map((t) => t.textContent)).toEqual(["u"]);
  expect(window.document.getElementById("filter-selector")).toBeNull();
  expect(visible(panelOf(window, "general"))).toBe(true);
  expect(fieldOf(panelOf(window, "general"), "snInput").value).toBe("100");
  expect(imagingFilters(form)).toBeNull();
  expect(window.document.querySelectorAll("[data-exposure]")).toHaveLength(2);
});

test.each(["North", "South"])(
  "an existing %s imaging observation whose filters share one exposure opens unchecked and sends it only once changed",
  async (site) => {
    const { window, form } = await existingImaging([TC(60, 3), TC(60, 3)], { site });

    expect(boxOf(window).checked).toBe(false);
    expect(boxOf(window).disabled).toBe(false);
    expect(fieldOf(panelOf(window, "general"), "exposureTimeInput").disabled).toBe(false);
    expect(imagingFilters(form)).toBeNull();

    change(fieldOf(panelOf(window, "general"), "numExposuresInput"), "5");

    const sent = imagingFilters(form);
    expect(sent).toHaveLength(2);
    expect(sent.map((f) => f.numExposuresInput)).toEqual(["5", "5"]);
    expect(sent.map((f) => f.exposureTimeInput)).toEqual(["60", "60"]);
  },
);

test("an existing observation whose filters differ opens checked with each tab's own values", async () => {
  const { window, form } = await existingImaging([TC(60, 3), SN(100), TC(10, 2)]);

  expect(boxOf(window).checked).toBe(true);
  expect(tabsOf(window).map((t) => t.textContent)).toEqual(["g", "r+RG610", "i"]);
  expect(fieldOf(panelOf(window, "0"), "exposureTimeInput").value).toBe("60");
  expect(fieldOf(panelOf(window, "1"), "exposureModeSelect").value).toBe("Signal / Noise");
  expect(fieldOf(panelOf(window, "1"), "snInput").value).toBe("100");
  expect(fieldOf(panelOf(window, "2"), "numExposuresInput").value).toBe("2");
  expect(imagingFilters(form)).toBeNull();

  // Saving unchecked gives every filter the general.
  toggle(boxOf(window), false);
  const sent = imagingFilters(form);
  expect(sent).toHaveLength(3);
  expect(new Set(sent.map((f) => JSON.stringify({ ...f, filter: "" }))).size).toBe(1);
  expect(sent[0]).toMatchObject({ exposureModeSelect: "Time & Count", exposureTimeInput: "60" });

  toggle(boxOf(window), true);
  expect(fieldOf(panelOf(window, "1"), "snInput").value).toBe("100");
});

test("a locked imaging observation disables the checkbox and its fields, but its tabs still switch", async () => {
  const { window } = await existingImaging([TC(60, 3), SN(100)], { readOnly: true });

  expect(boxOf(window).checked).toBe(true);
  expect(boxOf(window).disabled).toBe(true);
  window.document.querySelectorAll("[data-exposure] select, [data-exposure] input").forEach((c) =>
    expect(c.disabled).toBe(true),
  );
  tabsOf(window)[1].click();
  expect(visible(panelOf(window, "1"))).toBe(true);
  expect(visible(panelOf(window, "0"))).toBe(false);
  expect(fieldOf(panelOf(window, "1"), "snInput").value).toBe("100");
});

test("an incomplete filter on a hidden tab is brought on screen when the form is checked", async () => {
  const { window, form } = await newImagingToO();
  const general = panelOf(window, "general");
  change(fieldOf(general, "exposureTimeInput"), "30");
  change(fieldOf(general, "numExposuresInput"), "4");
  change(fieldOf(general, "countWavelengthInput"), "650");
  toggle(boxOf(window), true);
  change(fieldOf(panelOf(window, "1"), "exposureTimeInput"), "");
  expect(visible(panelOf(window, "0"))).toBe(true);

  const missing = form.checkRequired();

  expect(missing).toContain("Exposure Time");
  expect(visible(panelOf(window, "1"))).toBe(true);
  expect(visible(panelOf(window, "0"))).toBe(false);
  expect(tabsOf(window)[1].classList.contains("active")).toBe(true);
});
