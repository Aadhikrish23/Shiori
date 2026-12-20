import type { Page } from "@playwright/test";

/**
 * Stand-in for the Socket.IO server, for tests that need no backend. Answers the Engine.IO v4 handshake over a
 * fully mocked WebSocket (open packet, namespace connect "40", ping "2" -> pong "3"), so the app's socket
 * connects cleanly and never produces a "WebSocket connection failed" console error.
 *
 * Call before `page.goto`. A later `routeWebSocket` registration wins over an earlier one, so this can be
 * layered over another mock. Returns `emit(event, payload)` to push server events (e.g. "job-progress") to every
 * open socket of the page.
 */
export async function mockSocket(page: Page) {
  const senders: Array<(event: string, payload: unknown) => void> = [];

  await page.routeWebSocket(/\/socket\.io\//, (ws) => {
    ws.send(
      "0" +
        JSON.stringify({
          sid: "mock-engine",
          upgrades: [],
          pingInterval: 3_600_000,
          pingTimeout: 3_600_000,
          maxPayload: 1_000_000,
        }),
    );
    ws.onMessage((message) => {
      const text = String(message);
      if (text.startsWith("40")) ws.send('40{"sid":"mock-socket"}');
      else if (text === "2") ws.send("3");
    });
    senders.push((event, payload) => ws.send(`42${JSON.stringify([event, payload])}`));
  });

  return { emit: (event: string, payload: unknown) => senders.forEach((send) => send(event, payload)) };
}
