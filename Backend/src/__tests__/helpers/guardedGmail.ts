import type { gmail_v1 } from "googleapis";

// A Gmail client that throws the moment anything reads a property called `send`, plus a fake Gmail behind it. Shared by
// gmailNoSend.test.ts (the provider) and tools.test.ts (the tools): both prove no send is ever reached.

export type Seen = string[];

// Every send attempt is recorded here BEFORE the proxy throws, so code that swallows the error (a try/catch
// around the call) still fails the test.
export const attempts: string[] = [];

export class SendAttempt extends Error {
  constructor(path: string) {
    super(`send was reached: ${path}`);
  }
}

// Wraps `target` so that reading any property named `send` throws, and records every path read.
export function guarded<T extends object>(target: T, seen: Seen, path = "gmail"): T {
  const trip = (here: string): never => {
    attempts.push(here);
    throw new SendAttempt(here);
  };
  return new Proxy(target, {
    get(obj, prop, receiver) {
      const here = `${path}.${String(prop)}`;
      if (typeof prop === "string" && prop.toLowerCase() === "send") trip(here);
      seen.push(here);
      const value = Reflect.get(obj, prop, receiver);
      return value !== null && typeof value === "object" ? guarded(value as object, seen, here) : value;
    },
    has(obj, prop) {
      if (typeof prop === "string" && prop.toLowerCase() === "send") trip(`${path}.${String(prop)}`);
      return Reflect.has(obj, prop);
    },
  });
}

const header = (name: string, value: string) => ({ name, value });

export function fakeGmail(calls?: string[]) {
  const message = {
    id: "m1",
    threadId: "t1",
    snippet: "snip",
    labelIds: ["INBOX"],
    payload: {
      headers: [
        header("From", "Sender <sender@x.test>"),
        header("Subject", "Hello"),
        header("Message-ID", "<orig@x.test>"),
      ],
      parts: [{ body: { data: Buffer.from("hello body").toString("base64") } }],
    },
  };
  let draftNo = 0;
  return {
    users: {
      messages: {
        list: async () => ({ data: { messages: [{ id: "m1" }], resultSizeEstimate: 1 } }),
        get: async () => ({ data: message }),
        modify: async (args: { id: string; requestBody?: { addLabelIds?: string[]; removeLabelIds?: string[] } }) => {
          const add = args.requestBody?.addLabelIds?.join(",") ?? "";
          const remove = args.requestBody?.removeLabelIds?.join(",") ?? "";
          calls?.push(`messages.modify ${args.id} add=${add} remove=${remove}`);
          return { data: {} };
        },
      },
      labels: {
        list: async () => ({ data: { labels: [{ id: "L1", name: "other" }] } }),
        create: async () => ({ data: { id: "L2" } }),
      },
      drafts: {
        create: async () => {
          calls?.push("drafts.create");
          return { data: { id: `d${++draftNo}`, message: { id: `dm${draftNo}` } } };
        },
        update: async (args: { id: string }) => {
          calls?.push(`drafts.update ${args.id}`);
          if (args.id === "gone") throw Object.assign(new Error("not found"), { code: 404 });
          return { data: { id: args.id, message: { id: "dm-upd" } } };
        },
        delete: async (args: { id: string }) => {
          calls?.push(`drafts.delete ${args.id}`);
          if (args.id === "gone") throw Object.assign(new Error("not found"), { code: 404 });
          return { data: {} };
        },
      },
    },
  };
}

