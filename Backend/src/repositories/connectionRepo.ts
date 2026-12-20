import { prisma } from "../db/prisma";
import { Connection, Prisma } from "../generated/prisma/client";
import { Provider, ScheduleType } from "../generated/prisma/enums";
import { isUuid } from "../types/ids";
import { workspaceOfAccount } from "./workspace";

export type { Connection };

// One mailbox belongs to one account only.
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
// Raw SQL gets no search_path from the adapter, so the schema is named explicitly (same source as db/prisma.ts).
const schema = new URL(process.env.DATABASE_URL ?? "postgres://x").searchParams.get("schema") ?? "shiori";
if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(schema)) throw new Error("invalid schema name in DATABASE_URL");
const connectionsTable = Prisma.raw(`"${schema}"."connections"`);
const providerType = Prisma.raw(`"${schema}"."Provider"`);

export const findByProviderAccount = async (
  provider: Provider,
  providerAccountId: string,
): Promise<Connection | null> => {
  const rows = await prisma.$queryRaw<{ id: string }[]>`
    SELECT id::text AS id FROM ${connectionsTable}
    WHERE provider = ${provider}::${providerType}
      AND lower(provider_account_id) = lower(${providerAccountId.trim()})
    LIMIT 1`;
  return rows.length ? findById(rows[0].id) : null;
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

  // Any account, including this one, counts as a duplicate.
  if (await findByProviderAccount("gmail", providerAccountId)) throw new AlreadyConnected();

  const workspaceId = await workspaceOfAccount(accountId);
  try {
    return await prisma.connection.create({
      data: {
        workspaceId,
        accountId,
        provider: "gmail",
        address,
        providerAccountId,
        accessToken: data.accessToken,
        refreshToken: data.refreshToken,
      },
    });
  } catch (e) {
    // A concurrent connect won the race between the check above and the insert.
    if (isUniqueViolation(e)) throw new AlreadyConnected();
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
