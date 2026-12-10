const { JSDOM } = require("jsdom");
const { js_dir } = require("./testConfig.js");
const fs = require("fs");
const path = require("path");

/** A window with utils and run_setup.js loaded, plus a model on a mocked api. */
function setup(post) {
  const dom = new JSDOM("<!DOCTYPE html><body></body>", {
    runScripts: "dangerously",
  });
  for (const file of ["utils.js", "dragons_app/run_setup.js"]) {
    const script = dom.window.document.createElement("script");
    script.textContent = fs.readFileSync(path.join(js_dir, file), "utf8");
    dom.window.document.head.appendChild(script);
  }
  const { window } = dom;
  window.toast = { show: jest.fn() };
  // JSDOM has no Response, so use a minimal one the script's instanceof accepts.
  window.Response = class Response {
    constructor(body, parse) {
      this._body = body;
      this._parse = parse;
    }
    async json() {
      if (this._parse) throw new SyntaxError("Unexpected token <");
      return this._body;
    }
  };
  const RunSetupModel = window.eval("RunSetupModel");
  const model = new RunSetupModel(1, { api: { post: post(window) } });
  return { window, model };
}

const TOAST_FAILED = "The DRAGONS run could not be initialized.";
const rejecting = (make) => (window) => jest.fn().mockRejectedValue(make(window));

test("success without skipped files shows only the created toast", async () => {
  const { window, model } = setup(() => jest.fn().mockResolvedValue({ skipped_files: [] }));
  await model.submitForm(new window.FormData());
  expect(window.toast.show).toHaveBeenCalledTimes(1);
  expect(window.toast.show.mock.calls[0][0]).toMatchObject({
    label: "Run Created",
    color: "success",
  });
});

test("success with skipped files adds an escaped warning toast", async () => {
  const skipped = [
    { file: "a<b>&.fits", reason: "cannot be read as Gemini data" },
    { file: "gone.fits", reason: "no longer on disk" },
  ];
  const { window, model } = setup(() => jest.fn().mockResolvedValue({ skipped_files: skipped }));
  await model.submitForm(new window.FormData());
  expect(window.toast.show).toHaveBeenCalledTimes(2);
  expect(window.toast.show.mock.calls[0][0].label).toBe("Run Created");
  expect(window.toast.show.mock.calls[1][0]).toEqual({
    label: "Files Skipped",
    message:
      '<span class="d-block mb-1">The run was created without these files:</span>' +
      '<ul class="mb-0 ps-3">' +
      "<li>a&lt;b&gt;&amp;.fits: cannot be read as Gemini data.</li>" +
      "<li>gone.fits: no longer on disk.</li>" +
      "</ul>",
    color: "warning",
    autohide: false,
    allowHtml: true,
  });
});

test("failure shows the server detail", async () => {
  const { window, model } = setup(
    rejecting((w) => new w.Response({ detail: "Boom <x>", skipped_files: [] }))
  );
  jest.spyOn(console, "error").mockImplementation(() => {});
  await model.submitForm(new window.FormData());
  expect(window.toast.show).toHaveBeenCalledTimes(1);
  expect(window.toast.show.mock.calls[0][0]).toEqual({
    label: "Run Failed",
    message: `${TOAST_FAILED} Boom &lt;x&gt;`,
    color: "danger",
    autohide: false,
    allowHtml: true,
  });
});

test("failure with skipped files lists them", async () => {
  const { window, model } = setup(
    rejecting(
      (w) =>
        new w.Response({
          detail: "No files.",
          skipped_files: [{ file: "bad.fits", reason: "no longer on disk" }],
        })
    )
  );
  jest.spyOn(console, "error").mockImplementation(() => {});
  await model.submitForm(new window.FormData());
  expect(window.toast.show.mock.calls[0][0]).toEqual({
    label: "Run Failed",
    message:
      `<span class="d-block mb-2">${TOAST_FAILED} No files.</span>` +
      '<span class="d-block mb-1">These files were left out:</span>' +
      '<ul class="mb-0 ps-3"><li>bad.fits: no longer on disk.</li></ul>',
    color: "danger",
    autohide: false,
    allowHtml: true,
  });
});

test.each([
  ["unparsable body", (w) => new w.Response(null, true)],
  ["network error", (w) => new w.TypeError("Failed to fetch")],
])("failure with %s shows the generic message", async (_name, make) => {
  const { window, model } = setup(rejecting(make));
  jest.spyOn(console, "error").mockImplementation(() => {});
  await model.submitForm(new window.FormData());
  expect(window.toast.show).toHaveBeenCalledTimes(1);
  expect(window.toast.show.mock.calls[0][0].message).toBe(TOAST_FAILED);
});
