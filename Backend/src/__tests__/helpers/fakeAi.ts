import http from "node:http";
import type { AddressInfo } from "node:net";
import { once } from "node:events";

// An in-process HTTP server standing in for the AI service: records each request and answers as scripted.
// No model, no network beyond 127.0.0.1.
export type FakeAi = {
  url: string;
  requests: { path: string; body: any }[];
  /** Answer 200 {body: text} from now on. */
  answer(text: string): void;
  /** Answer 200 with this exact JSON from now on (for malformed answers). */
  json(value: unknown): void;
  /** Answer with this status and an upstream-looking error text. */
  status(code: number): void;
  /** Accept the request and never answer. */
  hang(): void;
  /** How many requests the client dropped before they were answered. */
  readonly closedByClient: number;
  close(): Promise<void>;
};

export const UPSTREAM_ERROR_TEXT = "UPSTREAM-SECRET-DETAIL Traceback model exploded";

export async function startFakeAi(): Promise<FakeAi> {
  let mode: { kind: "answer"; text: string } | { kind: "json"; value: unknown } | { kind: "status"; code: number } | { kind: "hang" } =
    { kind: "answer", text: "Thanks, noted." };
  let closed = 0;
  const requests: FakeAi["requests"] = [];

  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    res.on("close", () => {
      if (!res.writableFinished) closed++;
    });
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      let body: any = null;
      try {
        body = JSON.parse(Buffer.concat(chunks).toString("utf-8"));
      } catch {
        body = null;
      }
      requests.push({ path: req.url ?? "", body });
      const send = (code: number, payload: unknown) => {
        res.writeHead(code, { "content-type": "application/json" });
        res.end(JSON.stringify(payload));
      };
      if (mode.kind === "hang") return;
      if (mode.kind === "status") return send(mode.code, { detail: UPSTREAM_ERROR_TEXT });
      if (mode.kind === "json") return send(200, mode.value);
      send(200, { body: mode.text });
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  return {
    url,
    requests,
    answer: (text) => void (mode = { kind: "answer", text }),
    json: (value) => void (mode = { kind: "json", value }),
    status: (code) => void (mode = { kind: "status", code }),
    hang: () => void (mode = { kind: "hang" }),
    get closedByClient() {
      return closed;
    },
    close: async () => {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}
