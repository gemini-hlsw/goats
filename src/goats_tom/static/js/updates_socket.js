/**
 * UpdatesSocket keeps the WebSocket that carries live updates to every page open,
 * reconnecting with a growing delay whenever it drops.
 */
class UpdatesSocket {
  /** Milliseconds before the first reconnection attempt. */
  static INITIAL_DELAY_MS = 1000;

  /** Longest wait, in milliseconds, between reconnection attempts. */
  static MAX_DELAY_MS = 30000;

  /**
   * @param {string} url - The WebSocket URL.
   * @param {Object} handlers - What to do with the socket.
   * @param {Function} [handlers.onOpen] - Called on every open, the first and each reconnection.
   * @param {Function} [handlers.onMessage] - Called with each message, parsed from JSON.
   */
  constructor(url, { onOpen = () => {}, onMessage = () => {} } = {}) {
    this.url = url;
    this.onOpen = onOpen;
    this.onMessage = onMessage;
    this.delay = UpdatesSocket.INITIAL_DELAY_MS;
    this.connect();
  }

  /** Opens the socket and wires its events. */
  connect() {
    this.socket = new WebSocket(this.url);

    this.socket.onopen = () => {
      console.log("WebSocket connection established");
      this.delay = UpdatesSocket.INITIAL_DELAY_MS;
      this.onOpen();
    };

    this.socket.onmessage = (event) => {
      this.onMessage(JSON.parse(event.data));
    };

    this.socket.onclose = (event) => {
      console.log("WebSocket connection closed", event);
      setTimeout(() => this.connect(), this.delay);
      this.delay = Math.min(this.delay * 2, UpdatesSocket.MAX_DELAY_MS);
    };

    this.socket.onerror = (error) => {
      console.log("WebSocket error", error);
    };
  }
}
