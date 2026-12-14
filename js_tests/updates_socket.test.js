const fs = require("fs");
const path = require("path");
const { js_dir } = require("./testConfig.js");

const script = fs.readFileSync(path.join(js_dir, "updates_socket.js"), "utf8");

class FakeWebSocket {
  static instances = [];
  constructor(url) {
    this.url = url;
    FakeWebSocket.instances.push(this);
  }
}

function build(handlers) {
  FakeWebSocket.instances = [];
  const factory = new Function(
    "WebSocket", "setTimeout", "console",
    `${script}; return UpdatesSocket;`
  );
  const UpdatesSocket = factory(FakeWebSocket, (callback, ms) => timers.push({ callback, ms }), { log: () => {} });
  return new UpdatesSocket("ws://goats.test/ws/updates/", handlers);
}

let timers;
beforeEach(() => {
  timers = [];
});

const last = () => FakeWebSocket.instances.at(-1);

test("connects to the given url", () => {
  build();

  expect(last().url).toBe("ws://goats.test/ws/updates/");
});

test("onOpen runs on the first open and on every reconnection", () => {
  const onOpen = jest.fn();
  build({ onOpen });

  last().onopen();
  last().onclose({});
  timers.shift().callback();
  last().onopen();

  expect(FakeWebSocket.instances).toHaveLength(2);
  expect(onOpen).toHaveBeenCalledTimes(2);
});

test("messages are passed parsed", () => {
  const onMessage = jest.fn();
  build({ onMessage });

  last().onmessage({ data: JSON.stringify({ update: "download", unique_id: "a" }) });

  expect(onMessage).toHaveBeenCalledWith({ update: "download", unique_id: "a" });
});

test("the reconnection delay doubles up to 30 seconds", () => {
  build();
  const delays = [];

  for (let i = 0; i < 7; i++) {
    last().onclose({});
    const timer = timers.shift();
    delays.push(timer.ms);
    timer.callback();
  }

  expect(delays).toEqual([1000, 2000, 4000, 8000, 16000, 30000, 30000]);
});

test("the delay resets once the socket opens", () => {
  build();

  last().onclose({});
  timers.shift().callback();
  last().onclose({});
  timers.shift().callback();
  last().onopen();
  last().onclose({});

  expect(timers.shift().ms).toBe(1000);
});
