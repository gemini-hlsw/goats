const { JSDOM } = require("jsdom");
const { js_dir } = require("./testConfig.js");
const fs = require("fs");
const path = require("path");

function buildPanel() {
  const { window } = new JSDOM("<!DOCTYPE html><body></body>", {
    runScripts: "dangerously",
  });
  [
    path.join(js_dir, "../tom-select/tom-select.base.js"),
    path.join(js_dir, "utils.js"),
    path.join(js_dir, "gpp/lookups.js"),
    path.join(js_dir, "gpp/formatters.js"),
    path.join(js_dir, "gpp/program_observations_panel.js"),
  ].forEach((file) => {
    const script = window.document.createElement("script");
    script.textContent = fs.readFileSync(file, "utf8");
    window.document.head.appendChild(script);
  });
  const ProgramObservationsPanel = window.eval("ProgramObservationsPanel");
  const panel = new ProgramObservationsPanel(window.document.body);
  const find = (id) => window.document.getElementById(id);
  return { panel, window, find };
}

const observations = [
  { id: "o-1", title: "One" },
  { id: "o-2", title: "Two" },
  { id: "o-3", title: "Bias", calibrationRole: "BIAS" },
];

/** Select an observation as the user does, then load the list again. */
function reload(selected, loaded) {
  const { panel, window, find } = buildPanel();
  const told = [];
  panel.onNormalSelect((id) => told.push(id));
  panel.updateNormalObservations(observations);
  panel.updateTooConfigurations([]);
  find("normalObservationSelect").value = selected;
  find("normalObservationSelect").dispatchEvent(new window.Event("change"));

  const { selection } = panel;
  panel.toggleAllButtons(true);
  panel.clearNormalSelect();
  panel.toggleNormalLoading(true);
  panel.updateNormalObservations(loaded);
  panel.toggleNormalLoading(false);
  panel.restoreSelection(selection);
  return { find, told, selection };
}

const disabled = (find) =>
  ["updateButton", "saveButton", "createNewButton"].map((id) => find(id).disabled);

describe("the selection, once the lists are loaded again", () => {
  test.each(["o-2", "o-3"])("is %s as before, with its buttons", (id) => {
    const { find, selection } = reload(id, observations);

    expect(selection).toEqual({ normal: id, too: "", disabled: [false, false, true] });
    expect(find("normalObservationSelect").value).toBe(id);
    expect(find("normalObservationSelect").tomselect.getValue()).toBe(id);
    expect(disabled(find)).toEqual([false, false, true]);
  });

  test("is not told to the handlers, which would render the form again", () => {
    const { told } = reload("o-2", observations);

    expect(told).toEqual(["o-2"]);
  });

  test("is empty when it is no longer in the list", () => {
    const { find } = reload("o-2", observations.slice(0, 1));

    expect(find("normalObservationSelect").value).toBe("");
  });
});

describe("the dropdown order, after picking through Tom Select", () => {
  const science = [
    { id: "o-12f9a", title: "A" },
    { id: "o-12fe9", title: "B" },
  ];
  const calibrations = [
    { id: "o-13290", title: "Wolf 1346", calibrationRole: "SPECIAL" },
    { id: "o-13291", title: "Twilight", calibrationRole: "TWILIGHT" },
    { id: "o-13292", title: "Untargeted", calibrationRole: "SPECIAL" },
  ];
  const configurations = ["cr-1", "cr-2", "cr-3"].map((id) => ({ id, configuration: {} }));
  const expectedNormal = "o-12f9a o-12fe9 [Calibrations] o-13290 o-13291 o-13292";

  const tomSelectOf = ({ find }, id) => find(id).tomselect;

  function loaded() {
    const ctx = buildPanel();
    ctx.panel.onNormalSelect(() => {});
    ctx.panel.onTooSelect(() => {});
    ctx.panel.updateNormalObservations([...science, ...calibrations]);
    ctx.panel.updateTooConfigurations(configurations);
    ctx.normal = tomSelectOf(ctx, "normalObservationSelect");
    ctx.too = tomSelectOf(ctx, "tooObservationSelect");
    return ctx;
  }

  /** Dropdown as drawn: group headers and option values, in order. */
  function order(tomSelect) {
    tomSelect.refreshOptions(false);
    return [...tomSelect.dropdown_content.querySelectorAll(".optgroup-header, .option")]
      .map((el) => (el.classList.contains("optgroup-header") ? `[${el.textContent}]` : el.dataset.value))
      .join(" ");
  }

  test("keeps science observations before the calibrations after a ToO pick", () => {
    const { normal, too } = loaded();

    normal.addItem("o-12f9a");
    normal.addItem("o-12fe9");
    too.addItem("cr-2");

    expect(order(normal)).toBe(expectedNormal);
  });

  test("keeps order, grouping and value when the select is toggled", () => {
    const { panel, normal, find } = loaded();
    normal.addItem("o-12f9a");
    normal.addItem("o-12fe9");

    panel.toggleNormalSelect(true);
    panel.toggleNormalSelect(false);
    panel.toggleNormalLoading(true);
    panel.toggleNormalLoading(false);

    expect(order(normal)).toBe(expectedNormal);
    expect(find("normalObservationSelect").value).toBe("o-12fe9");
    expect(normal.getValue()).toBe("o-12fe9");
  });

  test("keeps the ToO configurations in order after picking an observation", () => {
    const { normal, too } = loaded();

    too.addItem("cr-2");
    normal.addItem("o-12f9a");

    expect(order(too)).toBe("cr-1 cr-2 cr-3");
  });

  test("mirrors the disabled state and resets the other select to its placeholder", () => {
    const { panel, normal, too, find } = loaded();

    too.addItem("cr-2");
    normal.addItem("o-12f9a");
    expect(find("tooObservationSelect").value).toBe("");
    expect(too.getValue()).toBe("");

    panel.toggleNormalSelect(true);
    expect(normal.isDisabled).toBe(true);
    panel.toggleNormalSelect(false);
    expect(normal.isDisabled).toBe(false);
  });
});
