const { JSDOM } = require("jsdom");
const fs = require("fs");
const path = require("path");
const { js_dir } = require("./testConfig.js");

const script = fs.readFileSync(path.join(js_dir, "download_progress.js"), "utf8");
const windows = [];
afterEach(() => windows.splice(0).forEach((window) => window.close()));

function build({ fetch, banner = true } = {}) {
  const dom = new JSDOM(
    `<span id="downloadBadge" class="d-none">0</span>
     ${banner ? '<div id="downloadTasksBanner"></div>' : ""}
     <div id="noDownloadsMessage"></div>`,
    { runScripts: "outside-only" }
  );
  windows.push(dom.window);
  dom.window.fetch = fetch || jest.fn(() => new Promise(() => {}));
  dom.window.eval(
    script + "\n;window.update = updateDownloadProgress;" +
      "window.poll = fetchOngoingTasks;"
  );
  const byId = (id) => dom.window.document.getElementById(id);
  return {
    window: dom.window,
    badge: byId("downloadBadge"),
    list: byId("downloadTasksBanner"),
    empty: byId("noDownloadsMessage"),
  };
}

const flush = () => new Promise((resolve) => setImmediate(resolve));

const respond = (body, extra = {}) =>
  jest.fn(() => Promise.resolve({ ok: true, redirected: false, json: async () => body, ...extra }));

const serverItem = (id, extra = {}) => ({
  unique_id: id, label: `Download ${id}`, status: "Running", done: false, error: false, ...extra,
});

const progress = (id, extra = {}) => ({
  unique_id: id, label: `Download ${id}`, message: "", status: "Running",
  downloaded_bytes: "1 KB", done: false, error: false, ...extra,
});

test("the badge counts running downloads and hides when they finish", () => {
  const { window, badge } = build();

  window.update(progress("a"));
  window.update(progress("b"));
  window.update(progress("a"));
  expect(badge.textContent).toBe("2");
  expect(badge.classList.contains("d-none")).toBe(false);

  window.update(progress("a", { done: true }));
  expect(badge.textContent).toBe("1");

  window.update(progress("b", { error: true }));
  expect(badge.classList.contains("d-none")).toBe(true);
});

test("the badge caps at 9+ like the bell", () => {
  const { window, badge } = build();

  for (let i = 0; i < 12; i++) window.update(progress(`d${i}`));

  expect(badge.textContent).toBe("9+");
});

test("a download is shown as a row with its label, size and status", () => {
  const { window, list } = build();

  window.update(progress("a"));

  const row = list.querySelector(".download-row");
  expect(row.querySelector(".download-title").textContent).toBe("Download a");
  expect(row.querySelector(".download-meta").textContent).toContain("1 KB");
  expect(row.querySelector(".download-meta").textContent).toContain("Running");
});

test("the empty message hides while there are rows and returns after them", () => {
  const { window, list, empty } = build();
  // Finished rows are removed after a delay; run it straight away.
  window.setTimeout = (callback) => callback();

  window.update(progress("a"));
  expect(empty.classList.contains("d-none")).toBe(true);

  window.update(progress("a", { done: true, status: "Done" }));
  expect(list.childElementCount).toBe(0);
  expect(empty.classList.contains("d-none")).toBe(false);
});

describe("loading the state from the server", () => {
  test("a running download from the server is shown", async () => {
    const { window, list, badge } = build({ fetch: respond([serverItem("a")]) });

    await window.poll();

    const row = list.querySelector(".download-row");
    expect(row.querySelector(".download-title").textContent).toBe("Download a");
    expect(row.querySelector(".download-meta").textContent).toContain("Running");
    expect(badge.textContent).toBe("1");
  });

  test("the request carries the active ids", async () => {
    const fetch = respond([]);
    const { window } = build({ fetch });
    window.update(progress("a"));
    window.update(progress("b"));

    await window.poll();

    const url = new URL(fetch.mock.calls.at(-1)[0], "http://goats.test");
    expect(url.pathname).toBe("/api/ongoing-tasks/");
    expect(url.searchParams.getAll("unique_id")).toEqual(["a", "b"]);
  });

  test("nothing is fetched without the downloads panel", async () => {
    const fetch = respond([]);
    const { window } = build({ fetch, banner: false });

    await window.poll();

    expect(fetch).not.toHaveBeenCalled();
  });

  test("a snapshot does not overwrite a row the WebSocket shows as running", async () => {
    const { window, list } = build({ fetch: respond([serverItem("a")]) });
    window.update(progress("a", { status: "Unbundling GHOST data...", downloaded_bytes: "5 KB" }));

    await window.poll();

    const meta = list.querySelector(".download-meta").textContent;
    expect(meta).toContain("Unbundling GHOST data...");
    expect(meta).toContain("5 KB");
  });

  test("a snapshot that reports a shown row as done finishes it", async () => {
    const done = serverItem("a", { status: "Done.", done: true });
    const { window, list, badge } = build({ fetch: respond([done]) });
    window.update(progress("a"));
    const timeouts = [];
    window.setTimeout = (callback) => timeouts.push(callback);

    await window.poll();

    const bar = list.querySelector(".progress-bar");
    expect(bar.classList.contains("text-bg-secondary")).toBe(true);
    expect(badge.classList.contains("d-none")).toBe(true);
    expect(list.childElementCount).toBe(1);
    timeouts.forEach((callback) => callback());
    expect(list.childElementCount).toBe(0);
  });

  test("a snapshot that reports a shown row as failed turns its bar red", async () => {
    const failed = serverItem("a", { status: "Failed.", done: true, error: true });
    const { window, list } = build({ fetch: respond([failed]) });
    window.update(progress("a"));
    window.setTimeout = () => {};

    await window.poll();

    expect(list.querySelector(".progress-bar").classList.contains("text-bg-danger")).toBe(true);
  });

  test("a row that arrives already done is coloured and removed", () => {
    const { window, list } = build();
    const timeouts = [];
    window.setTimeout = (callback) => timeouts.push(callback);

    window.update(progress("a", { status: "Done.", done: true }));

    expect(list.querySelector(".progress-bar").classList.contains("text-bg-secondary")).toBe(true);
    timeouts.forEach((callback) => callback());
    expect(list.childElementCount).toBe(0);
  });

  test("a snapshot does not bring back a download already seen finishing", async () => {
    const { window, list, badge } = build({ fetch: respond([serverItem("a")]) });
    window.setTimeout = (callback) => callback();
    window.update(progress("a"));
    window.update(progress("a", { done: true }));

    await window.poll();

    expect(list.childElementCount).toBe(0);
    expect(badge.classList.contains("d-none")).toBe(true);
  });

  test.each([
    ["a failed response", { ok: false, status: 500 }],
    ["a redirect to the login page", { redirected: true }],
  ])("%s is logged and leaves the panel unchanged", async (_, extra) => {
    const error = jest.spyOn(console, "error").mockImplementation(() => {});
    const { window, list, badge } = build({ fetch: respond([serverItem("a")], extra) });

    await window.poll();

    expect(error).toHaveBeenCalled();
    expect(list.childElementCount).toBe(0);
    expect(badge.classList.contains("d-none")).toBe(true);
    error.mockRestore();
  });
});
