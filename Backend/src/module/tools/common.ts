import * as connectionRepo from "../../repositories/connectionRepo";
import type { Account } from "../../repositories/accountRepo";
import type { Connection } from "../../repositories/connectionRepo";
import { OwnerNotFound } from "../../repositories/workspace";
import { UnknownConnection } from "../../services/connectionScope";
import { BadFilter } from "../../services/emailServices";
import { NoArchivedRecord } from "../../services/messageService";
import { DraftNotSupported, MessageNotFound, NoReplyAddress, ReconnectRequired } from "../../services/providers";
import { BadReplyInput } from "../../services/replyService";
import { AiBadAnswer, AiUnavailable } from "../../services/aiErrors";
import { flattenHeaderText, stripInvisible } from "../../utils/replyText";
import { errorFields } from "../../utils/logFields";
import { isUuid } from "../../types/ids";
import { ensureAccount } from "../auth";
import { ProblemError, type AuthInfo } from "../contract";
import { log } from "../runtime";

// Helpers shared by the tools. The rules every tool follows:
//  - Identity comes from `call.auth` and nothing else. Input is only ever read through the helpers below, by the names a
//    tool asks for, so a `userId` or `workspaceId` (or anything unknown) in the input is never looked at.
//  - Input is checked again here, whatever the host's schema said: types, lengths, enums, ranges.
//  - Errors are ProblemErrors with fixed text. Nothing from the mailbox, the database or the AI service reaches the answer
//    or the log; the log gets the tool name, ids and the error's class name and code.

export const MAX_MESSAGE_ID = 512;

export const badRequest = (detail: string) => new ProblemError(400, "bad_request", detail);
export const notFound = () => new ProblemError(404, "not_found", "Not found.");

// ---------- reading input ----------

export type Input = Readonly<Record<string, unknown>>;

export function asInput(raw: unknown): Input {
  if (raw === undefined || raw === null) return {};
  if (typeof raw !== "object" || Array.isArray(raw)) throw badRequest("The input must be an object.");
  return raw as Input;
}

// Own properties only, and null counts as "not given".
const field = (input: Input, name: string): unknown => {
  const value = Object.prototype.hasOwnProperty.call(input, name) ? input[name] : undefined;
  return value === null ? undefined : value;
};

export function optionalString(input: Input, name: string, max: number): string | undefined {
  const value = field(input, name);
  if (value === undefined) return undefined;
  if (typeof value !== "string") throw badRequest(`${name} must be text.`);
  if (value.length > max) throw badRequest(`${name} is too long.`);
  return value;
}

export function requiredString(input: Input, name: string, max: number): string {
  const value = optionalString(input, name, max);
  if (value === undefined || value.trim() === "") throw badRequest(`${name} is required.`);
  return value;
}

// A message id: 1 to 512 characters, no control characters.
export function messageIdOf(input: Input): string {
  const id = requiredString(input, "messageId", MAX_MESSAGE_ID);
  if (/[\x00-\x1F\x7F]/.test(id)) throw badRequest("messageId is not valid.");
  return id;
}

export function optionalBoolean(input: Input, name: string): boolean | undefined {
  const value = field(input, name);
  if (value === undefined) return undefined;
  if (typeof value !== "boolean") throw badRequest(`${name} must be true or false.`);
  return value;
}

export function optionalInteger(input: Input, name: string, min: number, max: number): number | undefined {
  const value = field(input, name);
  if (value === undefined) return undefined;
  if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max) {
    throw badRequest(`${name} must be a whole number from ${min} to ${max}.`);
  }
  return value;
}

export function optionalOneOf<T extends string>(input: Input, name: string, allowed: readonly T[]): T | undefined {
  const value = field(input, name);
  if (value === undefined) return undefined;
  if (typeof value !== "string" || !allowed.includes(value as T)) throw badRequest(`${name} is not one of: ${allowed.join(", ")}.`);
  return value as T;
}

const MAX_CONNECTION_IDS = 50;

// `connectionIds`: a list of ids. An id that is not a uuid cannot be one of the caller's connections: the same 404 as a
// foreign one. An empty list means "not given" (all of the caller's connections).
export function connectionIdsOf(input: Input): string[] | undefined {
  const value = field(input, "connectionIds");
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.length > MAX_CONNECTION_IDS) throw badRequest("connectionIds must be a short list of ids.");
  if (value.length === 0) return undefined;
  for (const id of value) if (typeof id !== "string" || !isUuid(id)) throw notFound();
  return value as string[];
}

// ---------- identity and ownership ----------

// The caller's account row, created on first sight (and the conformance probe seeded when that setting is on).
export const accountOf = (auth: AuthInfo): Promise<Account> => ensureAccount(auth);

// `connectionId` when given (it must be the caller's, else 404), otherwise the caller's only active connection.
export async function connectionOf(account: Account, input: Input): Promise<Connection> {
  const given = field(input, "connectionId");
  if (given === undefined) {
    const active = (await connectionRepo.listByAccount(account.id)).filter((c) => c.status === "active");
    if (active.length !== 1) {
      throw new ProblemError(
        400,
        "connection_required",
        active.length === 0 ? "No mailbox is connected." : "Name the mailbox with connectionId: more than one is connected.",
      );
    }
    return active[0]!;
  }
  if (typeof given !== "string") throw badRequest("connectionId must be text.");
  if (!isUuid(given)) throw notFound();
  const connection = await connectionRepo.findOwned(account.id, given);
  if (!connection) throw notFound();
  return connection;
}

// ---------- text that goes into a description ----------

// One line, no control, zero-width or bidi characters, runs of whitespace as one space, at most `max` characters (counted
// in code points; "…" marks a cut). Used on everything mail-derived that a description shows.
export function oneLine(text: unknown, max: number): string {
  const flat = stripInvisible(flattenHeaderText(String(text ?? "").slice(0, max * 4 + 16)))
    .replace(/\s+/g, " ")
    .trim();
  const points = Array.from(flat);
  return points.length > max ? `${points.slice(0, max).join("")}…` : flat;
}

// ---------- undo tokens ----------

// Small JSON text with ids (and the label or action to restore) in it. Never mail text.
const MAX_TOKEN = 1024;

export const encodeToken = (kind: string, fields: Record<string, string | boolean | null>): string =>
  JSON.stringify({ v: 1, k: kind, ...fields });

export function decodeToken(token: unknown, kind: string): Record<string, unknown> {
  if (typeof token !== "string" || token.length > MAX_TOKEN) throw badRequest("The undo token is not valid.");
  let parsed: unknown;
  try {
    parsed = JSON.parse(token);
  } catch {
    throw badRequest("The undo token is not valid.");
  }
  const t = parsed as Record<string, unknown> | null;
  if (!t || typeof t !== "object" || Array.isArray(t) || t.v !== 1 || t.k !== kind) throw badRequest("The undo token is not valid.");
  return t;
}

// A token field that must be short text without control characters.
export function tokenText(token: Record<string, unknown>, name: string, max: number): string {
  const value = token[name];
  if (typeof value !== "string" || !value || value.length > max || /[\x00-\x1F\x7F]/.test(value)) throw badRequest("The undo token is not valid.");
  return value;
}

export function tokenUuid(token: Record<string, unknown>, name: string): string {
  const value = token[name];
  if (!isUuid(value)) throw badRequest("The undo token is not valid.");
  return value;
}

// ---------- errors ----------

function toProblem(tool: string, err: unknown): unknown {
  if (err instanceof ProblemError) return err;
  if (err instanceof UnknownConnection || err instanceof MessageNotFound || err instanceof NoArchivedRecord || err instanceof OwnerNotFound) {
    return notFound();
  }
  if (err instanceof ReconnectRequired) return new ProblemError(409, "needs_reconnect", "The mailbox needs to be reconnected.");
  if (err instanceof BadFilter || err instanceof BadReplyInput) return badRequest(err.message); // fixed texts of ours
  if (err instanceof DraftNotSupported) return new ProblemError(422, "draft_not_supported", "This mailbox cannot save reply drafts.");
  if (err instanceof NoReplyAddress) return new ProblemError(422, "no_reply_address", "This message has no address to reply to.");
  if (err instanceof AiUnavailable) return new ProblemError(503, "ai_unavailable", "The reply assistant is not available right now.");
  if (err instanceof AiBadAnswer) return new ProblemError(502, "ai_bad_answer", "The reply assistant gave no usable answer.");
  // Anything else: log its class and code only (its message may hold mail text, an address or a token) and answer with a
  // plain error that says nothing.
  log().error("tool failed", { tool, ...errorFields(err) });
  return new Error("The tool failed.");
}

// Runs a tool body; whatever it throws leaves as a ProblemError with fixed text, or as one plain error.
export async function inTool<T>(tool: string, body: () => Promise<T>): Promise<T> {
  try {
    return await body();
  } catch (err) {
    throw toProblem(tool, err);
  }
}
