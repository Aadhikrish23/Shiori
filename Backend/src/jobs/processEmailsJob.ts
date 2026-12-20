import { UnrecoverableError } from "bullmq";
import { classifyEmailsBatch } from "../services/aiService";
import * as labelConfigRepo from "../repositories/labelConfigRepo";
import type { ILabelConfig } from "../repositories/labelConfigRepo";
import * as processedMessageRepo from "../repositories/processedMessageRepo";
import * as connectionRepo from "../repositories/connectionRepo";
import { OwnerNotFound } from "../repositories/workspace";
import { providerFor, ReconnectRequired } from "../services/providers";
import type { MailProvider } from "../services/providers";
import * as messageService from "../services/messageService";
import { log } from "../module/runtime";
import { errorFields } from "../utils/logFields";
import { publish } from "../queue/publish";
import type { Publish } from "../queue/publish";

export interface JobParams {
  connectionId: string;
  accountId: string;
  startTime?: Date;
  endTime?: Date;
  includeProcessed?: boolean;
  traceId: string;
}

// Everything the job talks to. Production uses the defaults; tests hand in fakes for the provider,
// the AI call and the publisher while the repositories stay real.
export interface JobDeps {
  providerFor: (connectionId: string) => Promise<MailProvider>;
  classify: typeof classifyEmailsBatch;
  labelRepo: Pick<typeof labelConfigRepo, "getLabelsForConnection">;
  messageRepo: Pick<typeof processedMessageRepo, "isProcessed" | "markAsProcessed" | "setImportant">;
  findConnection: typeof connectionRepo.findById;
  publish: Publish;
}

const defaultDeps: JobDeps = {
  providerFor: (id) => providerFor(id),
  classify: classifyEmailsBatch,
  labelRepo: labelConfigRepo,
  messageRepo: processedMessageRepo,
  findConnection: connectionRepo.findById,
  publish: (channel, payload) => publish(channel, payload),
};

function normalizeLabel(label: string) {
  return label.trim().toLowerCase();
}

export const processEmailsJob = async (
  {
    connectionId,
    accountId,
    startTime: startTimeParam,
    endTime: endTimeParam,
    includeProcessed = false,
    traceId,
  }: JobParams,
  job?: any,
  overrides: Partial<JobDeps> = {},
) => {
  const deps: JobDeps = { ...defaultDeps, ...overrides };
  log().info("job start", { traceId, connectionId, includeProcessed });

  let processedCount = 0;
  // Set when the connection is deleted under the job: nothing more is written or announced.
  let gone = false;

  try {
    if (!(await deps.findConnection(connectionId))) return { processedCount: 0 };

    const endTime = endTimeParam || new Date();
    const startTime =
      startTimeParam || new Date(endTime.getTime() - 5 * 60 * 1000);

    // Throws ReconnectRequired when the mailbox needs a new login (and flags the connection).
    const provider = await deps.providerFor(connectionId);

    log().info("stream fetch start", { traceId, startTime, endTime });

    const stream = provider.fetchMessages({ start: startTime, end: endTime });

    const labels: ILabelConfig[] = await deps.labelRepo.getLabelsForConnection(
      accountId,
      connectionId,
    );
    if (!labels.length) return { processedCount: 0 };

    const providerLabelMap = new Map<string, string>();

    for (const label of labels) {
      const labelName = `AI/${label.name}`;
      const labelId = await provider.ensureLabel(labelName);
      if (labelId) providerLabelMap.set(labelName, labelId);
    }

    const labelMap = new Map(
      labels.map((l) => [l.name.trim().toLowerCase(), l]),
    );

    // 🔥 CONCURRENCY CONTROL
    const runningTasks = new Set<Promise<void>>();

    // A failed batch is remembered (and rethrown once the others settle) instead of vanishing.
    let firstError: unknown;
    let aborted = false; // set when the stream failed: running batches stop at their next step
    const trackTask = (task: Promise<void>) => {
      runningTasks.add(task);
      task.then(
        () => runningTasks.delete(task),
        (e) => {
          runningTasks.delete(task);
          firstError ??= e;
        },
      );
    };
    const settled = (tasks: Set<Promise<void>>) =>
      Promise.allSettled([...tasks]).then(() => undefined);

    let totalFetched = 0;
    let totalProcessed = 0;

    const announce = async (payload: Record<string, unknown>) => {
      if (job && !gone && !aborted) {
        await deps.publish("job-progress", { accountId, connectionId, ...payload });
      }
    };

    // ============================
    // 🔥 STREAM LOOP
    // ============================
    try {
      for await (const batch of stream) {
        if (gone || firstError) break;

        let emailsToProcess = batch;

        // 🔥 FILTER PROCESSED (unchanged logic)
        if (!includeProcessed) {
          const processedChecks = await Promise.all(
            batch.map((email) => deps.messageRepo.isProcessed(connectionId, email.externalId)),
          );
          emailsToProcess = batch.filter((_, i) => !processedChecks[i]);
        }

        if (!emailsToProcess.length) continue;

        totalFetched += emailsToProcess.length;

        // 🔥 EMIT FETCHING
        await announce({ stage: "fetching", fetched: totalFetched });

        const task = (async () => {
          try {
            log().info("ai request", {
              traceId,
              size: emailsToProcess.length,
            });

            const aiResults = await deps.classify({
              emails: emailsToProcess.map((email) => ({
                id: email.externalId,
                subject: email.subject,
                sender: email.sender,
                body: email.snippet,
              })),
              labels: labels.map((l) => ({
                name: l.name,
                tags: l.tags,
                description: l.description,
              })),
            });

            log().info("ai response", {
              traceId,
              results: aiResults.length,
            });

            let localCount = 0;

            for (const aiResult of aiResults) {
              if (gone || aborted) return;

              const email = emailsToProcess.find((e) => e.externalId === aiResult.id);
              if (!email) continue;

              const cleanLabel = normalizeLabel(aiResult.label);
              let matchedLabel = labelMap.get(cleanLabel);

              if (!matchedLabel) {
                matchedLabel =
                  labelMap.get("others") || labelMap.get("promotions");
                if (!matchedLabel) continue;
              }

              const labelName = `AI/${matchedLabel.name}`;
              const labelId = providerLabelMap.get(labelName);
              if (!labelId) continue;

              await provider.applyLabel(email.externalId, labelId);

              let starred = false;
              if (aiResult.important) {
                await messageService.star(connectionId, email.externalId, provider);
                starred = true;
              } else if (
                aiResult.confidence >= 0.7 &&
                ["promotions", "spam", "updates"].includes(
                  matchedLabel.name.toLowerCase(),
                )
              ) {
                await messageService.archive(connectionId, email.externalId, provider);
              }

              await deps.messageRepo.markAsProcessed(connectionId, email.externalId, {
                category: matchedLabel.name,
                type: aiResult.type || "primary",
                action: aiResult.action || "info",
                confidence: aiResult.confidence || 0.6,
                subject: email.subject,
                from: email.sender,
                snippet: email.snippet,
              });

              // The star above ran before the row existed, so its flag update matched nothing: set it now.
              if (starred) await deps.messageRepo.setImportant(connectionId, email.externalId, true);

              processedCount++;
              localCount++;
            }

            totalProcessed += localCount;

            // 🔥 EMIT PROCESSING
            await announce({
              stage: "processing",
              processed: totalProcessed,
              fetched: totalFetched,
            });
          } catch (err) {
            // The connection was deleted while this batch ran: stop quietly, the rest follows.
            if (err instanceof OwnerNotFound) {
              gone = true;
              return;
            }
            throw err;
          }
        })();

        trackTask(task);

        // 🔥 LIMIT CONCURRENCY
        if (runningTasks.size >= 3) {
          await Promise.race([...runningTasks].map((t) => t.catch(() => undefined)));
        }
      }

    } catch (streamError) {
      // The stream failed (a dead grant, say) while batches are still being worked on: let them stop before
      // the job reports failure and its run lock is released, so nothing writes after the job is over.
      aborted = true;
      await settled(runningTasks);
      throw streamError;
    }

    // 🔥 WAIT FOR REMAINING TASKS
    await settled(runningTasks);
    if (firstError) throw firstError;

    if (gone) return { processedCount: 0 };

    log().info("job complete", {
      traceId,
      processedCount,
    });

    return { processedCount };
  } catch (err: any) {
    // A connection deleted meanwhile settles everything, whatever the failure was.
    if (err instanceof OwnerNotFound) return { processedCount: 0 };
    try {
      if (!(await deps.findConnection(connectionId))) return { processedCount: 0 };
    } catch {
      /* report the original error */
    }

    // The mailbox needs a new login: retrying cannot help, so BullMQ must not retry.
    if (err instanceof ReconnectRequired) {
      log().error("job needs reconnect", { traceId, connectionId });
      throw new UnrecoverableError(err.message);
    }

    // Name and code only: a mailbox or AI error message can carry mail text.
    log().error("job error", { traceId, ...errorFields(err) });
    throw err;
  }
};
