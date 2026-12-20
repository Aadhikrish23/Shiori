import { prisma, schemaName } from "../module/db";
import { Connection, Prisma } from "../generated/prisma/client";
import { Provider, ScheduleType } from "../generated/prisma/enums";
import { isUuid } from "../types/ids";
import { workspaceOfAccount } from "./workspace";

export type { Connection };

// One mailbox belongs to one account only. The database index is per workspace (inside Hina each workspace may connect
// the same address); the rule across accounts in standalone Shiori is the lookup in `createGmail`, which sees every row
// when row-level security is off.
export class AlreadyConnected extends Error {
  constructor() {
    super("This mailbox is already connected");
    this.name = "AlreadyConnected";
  }
}

const isUniqueViolation = (e: unknown) =>
  (e as { code?: string })?.code === "P2002" || /Unique constraint/i.test((e as Error)?.message ?? "");

export const listByAccount = (accountId: string): Promise<Connection[]> =>
  isUuid(accountId)
    ? prisma.connection.findMany({ where: { accountId }, orderBy: { createdAt: "asc" } })
    : Promise.resolve([]);

// Not found and not owned look the same (null), and so does a malformed id.
export const findOwned = (accountId: string, id: string): Promise<Connection | null> =>
  isUuid(accountId) && isUuid(id)
    ? prisma.connection.findFirst({ where: { id, accountId } })
    : Promise.resolve(null);

export const findById = (id: string): Promise<Connection | null> =>
  isUuid(id) ? prisma.connection.findUnique({ where: { id } }) : Promise.resolve(null);

// Migrated rows may hold the raw email case, so provider account ids are compared case-insensitively.
// Exact lower() comparison on purpose: Prisma's `mode: "insensitive"` can compile to ILIKE, where `_` and `%`
// in an address would act as wildcards and cause false matches.
// Raw SQL gets no search_path from the adapter, so the schema is named explicitly (the bound schema, per call).
// `db` is the bound client, or the transaction `createGmail` holds its lock in.
type Db = Pick<typeof prisma, "$queryRaw" | "connection">;

export const findByProviderAccount = async (
  provider: Provider,
  providerAccountId: string,
  db: Db = prisma,
): Promise<Connection | null> => {
  const connectionsTable = Prisma.raw(`"${schemaName()}"."connections"`);
  const providerType = Prisma.raw(`"${schemaName()}"."Provider"`);
  const rows = await db.$queryRaw<{ id: string }[]>`
    SELECT id::text AS id FROM ${connectionsTable}
    WHERE provider = ${provider}::${providerType}
      AND lower(provider_account_id) = lower(${providerAccountId.trim()})
    LIMIT 1`;
  return rows.length ? db.connection.findUnique({ where: { id: rows[0].id } }) : null;
};

export const createGmail = async (
  accountId: string,
  data: {
    address: string;
    providerAccountId: string;
    accessToken: string;
    refreshToken: string;
  },
): Promise<Connection> => {
  const address = data.address.trim().toLowerCase();
  const providerAccountId = data.providerAccountId.trim().toLowerCase();

  // Read before the transaction (it must not need a second connection while this one is held); a missing account is
  // reported after the duplicate check, as before.
  const workspace = await workspaceOfAccount(accountId).then(
    (id) => ({ id }),
    (error: unknown) => ({ error }),
  );
  try {
    // The database index is per workspace, so it no longer refuses two accounts connecting one mailbox at the same
    // moment in standalone Shiori. A transaction-scoped advisory lock on the address makes the lookup and the insert
    // one step: a concurrent connect waits, then sees the row. (Inside Hina the lookup only sees its own workspace.)
    return await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`shiori.connection:gmail:${providerAccountId}`}, 0))`;
      // Any account, including this one, counts as a duplicate.
      if (await findByProviderAccount("gmail", providerAccountId, tx)) throw new AlreadyConnected();
      if ("error" in workspace) throw workspace.error;
      return tx.connection.create({
        data: {
          workspaceId: workspace.id,
          accountId,
          provider: "gmail",
          address,
          providerAccountId,
          accessToken: data.accessToken,
          refreshToken: data.refreshToken,
        },
      });
    });
  } catch (e) {
    // The per-workspace unique index refused the insert (this workspace already has the address, e.g. a row the lookup
    // could not see). The advisory lock is database-wide, so it already serializes several app instances.
    if (e instanceof AlreadyConnected) throw e;
    if (isUniqueViolation(e)) throw new AlreadyConnected();
    throw e;
  }
};

// The account's connection at a fixed address, created when missing (and only then). Unlike `createGmail` it has no
// cross-account duplicate rule: the conformance probe seeds one per account, with a provider account id of its own.
// Only the workspace of the account is ever written (a foreign account is not visible, so it is OwnerNotFound).
export const ensureFixed = async (
  accountId: string,
  data: { address: string; providerAccountId: string; accessToken: string; refreshToken: string },
): Promise<Connection> => {
  const workspaceId = await workspaceOfAccount(accountId);
  const find = () => prisma.connection.findFirst({ where: { accountId, address: data.address } });
  const existing = await find();
  if (existing) return existing;
  try {
    return await prisma.connection.create({ data: { workspaceId, accountId, provider: "gmail", ...data } });
  } catch (e) {
    // A concurrent call created it between our read and our write.
    if (!isUniqueViolation(e)) throw e;
    const created = await find();
    if (created) return created;
    throw e;
  }
};

export const updateTokens = (id: string, accessToken: string, refreshToken?: string) =>
  prisma.connection.update({
    where: { id },
    data: { accessToken, ...(refreshToken ? { refreshToken } : {}) },
  });

// updateMany never throws when the row is missing (e.g. the connection was deleted mid-job).
export const markNeedsReconnect = (id: string) =>
  prisma.connection.updateMany({ where: { id }, data: { status: "needs_reconnect" } });

export const markActive = (id: string) =>
  prisma.connection.updateMany({ where: { id }, data: { status: "active" } });

// Deletes the connection; its messages and label opt-outs go with it (cascade). True when a row was deleted.
export const remove = async (accountId: string, id: string): Promise<boolean> => {
  if (!isUuid(accountId) || !isUuid(id)) return false;
  const { count } = await prisma.connection.deleteMany({ where: { id, accountId } });
  return count === 1;
};

export const setCurrentJobId = (id: string, jobId: string | null) =>
  prisma.connection.updateMany({
    where: { id },
    data: { currentJobId: jobId },
  });

// ---------- schedule ----------

// The API keeps the nested `schedule` shape the frontend already reads.
export const toScheduleView = (c: Connection) => ({
  enabled: c.scheduleEnabled,
  type: c.scheduleType,
  intervalMinutes: c.intervalMinutes,
  dailyInterval: c.dailyInterval,
  dailyTime: c.dailyTime,
  lastScheduledRunAt: c.lastScheduledRunAt,
  lastManualRunAt: c.lastManualRunAt,
  lastProcessedAt: c.lastProcessedAt,
  lastProcessedCount: c.lastProcessedCount,
  isRunning: c.isRunning,
  runningType: c.runningType,
});

export const isIntBetween = (v: unknown, min: number, max: number): v is number =>
  typeof v === "number" && Number.isInteger(v) && v >= min && v <= max;
export const DAILY_TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

// Only these fields may be set by the client; run-state fields are server-owned.
export const scheduleUpdateData = (updates: any): Prisma.ConnectionUpdateInput => {
  const data: Prisma.ConnectionUpdateInput = {};
  if (typeof updates?.enabled === "boolean") data.scheduleEnabled = updates.enabled;
  if (updates?.type === "interval" || updates?.type === "daily")
    data.scheduleType = updates.type as ScheduleType;
  // The routes reject out-of-range values with a 400 first (scheduleService.validateSchedule); these
  // bounds are the same, so nothing out of range can reach the row by any other path.
  if (isIntBetween(updates?.intervalMinutes, 1, 10080)) data.intervalMinutes = updates.intervalMinutes;
  if (isIntBetween(updates?.dailyInterval, 1, 365)) data.dailyInterval = updates.dailyInterval;
  if (typeof updates?.dailyTime === "string" && DAILY_TIME_RE.test(updates.dailyTime))
    data.dailyTime = updates.dailyTime;
  return data;
};

export const updateSchedule = (id: string, updates: any) =>
  prisma.connection.update({
    where: { id },
    data: scheduleUpdateData(updates),
  });

export const listScheduled = () =>
  prisma.connection.findMany({ where: { scheduleEnabled: true } });

// Atomic run lock: only one caller flips isRunning false -> true.
export const claimCronRun = async (id: string): Promise<boolean> => {
  const { count } = await prisma.connection.updateMany({
    where: { id, isRunning: false },
    data: { isRunning: true, runningType: "cron" },
  });
  return count === 1;
};

export const resetRunLock = (id: string) =>
  prisma.connection.updateMany({
    where: { id },
    data: { isRunning: false, runningType: null },
  });

export const touchScheduledRun = (id: string, at: Date) =>
  prisma.connection.updateMany({
    where: { id },
    data: { lastScheduledRunAt: at },
  });

export const recordProcessed = (id: string, count: number) =>
  prisma.connection.updateMany({
    where: { id },
    data: { lastProcessedAt: new Date(), lastProcessedCount: count },
  });

export const finishRun = (id: string, isCron: boolean) =>
  prisma.connection.updateMany({
    where: { id },
    data: {
      isRunning: false,
      ...(isCron
        ? { lastScheduledRunAt: new Date() }
        : { lastManualRunAt: new Date() }),
    },
  });
