import * as connectionRepo from "../repositories/connectionRepo";
import type { Connection } from "../repositories/connectionRepo";

// Thrown when a request names a connection that is not the caller's. Malformed, unknown and foreign
// ids are the same thing here, so the route answers all three with the same 404.
export class UnknownConnection extends Error {
  constructor() {
    super("Not found");
    this.name = "UnknownConnection";
  }
}

// `connectionIds` arrives as "a,b" or repeated query values from the URL, or as a list in a JSON body.
// Undefined means "not given"; anything else that is not a list of non-empty ids is refused.
const parseIds = (raw: unknown): string[] | undefined => {
  if (raw === undefined) return undefined;
  const parts = Array.isArray(raw) ? raw : [raw];
  const ids: string[] = [];
  for (const part of parts) {
    if (typeof part !== "string") throw new UnknownConnection();
    for (const id of part.split(",")) {
      const trimmed = id.trim();
      if (!trimmed) throw new UnknownConnection();
      ids.push(trimmed);
    }
  }
  if (Array.isArray(raw) && raw.length === 0) return [];
  return ids;
};

// The connections a request applies to: every one named must belong to the account (else the whole
// request fails with UnknownConnection, no partial result), or all of the account's when none is named.
export async function resolveOwnedConnections(
  accountId: string,
  raw: unknown,
): Promise<Connection[]> {
  const requested = parseIds(raw);
  // One query for the account's connections, then every named id is looked up in that set: a foreign,
  // unknown or malformed id simply is not in it. (No per-id query, however long the list is.)
  const mine = await connectionRepo.listByAccount(accountId);
  if (requested === undefined) return mine;

  const byId = new Map(mine.map((c) => [c.id, c]));
  const chosen = new Map<string, Connection>();
  for (const id of requested) {
    const c = byId.get(id.toLowerCase());
    if (!c) throw new UnknownConnection();
    chosen.set(c.id, c);
  }
  return [...chosen.values()];
}
