import { useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, Clock } from "lucide-react";
import { useId, useState } from "react";
import type { FormEvent } from "react";
import axios from "axios";
import { processBulk, processCustom, processEmails } from "../../../services/emailService";
import type { StartedJobs } from "../../../services/emailService";
import type { Connection } from "../../../services/connectionService";
import { isLive, useEmailStore } from "../../../store/emailStore";
import { useAuthStore } from "../../../store/authStore";
import { cn } from "../../../shared/ui/cn";
import Button from "../../../shared/ui/components/Button";
import ConnectionChip from "../../../shared/ui/components/ConnectionChip";
import Dialog from "../../../shared/ui/components/Dialog";
import Field, { Input } from "../../../shared/ui/components/Field";
import LinkButton from "../../../shared/ui/components/LinkButton";
import Notice from "../../../shared/ui/components/Notice";
import { apiMessage, apiStatus } from "../../connections/apiError";
import { jobKeys } from "../queryKeys";
import JobAnnouncer from "./JobAnnouncer";
import JobProgress from "./JobProgress";
import { useAppPath } from "../../../plugin/useAppPath";

type Mode = "new" | "range" | "bulk";

interface Props {
  open: boolean;
  onClose: () => void;
  connections: Connection[];
  colors: Record<string, number>;
}

/** What a failed start looks like to the person: the backend's own sentence where it has one. */
type StartError =
  | { kind: "none"; skipped: string[] }
  | { kind: "message"; text: string };

const startError = (err: unknown): StartError => {
  const status = apiStatus(err);
  if (status === 400 && apiMessage(err) === "No connected mailbox") {
    const skipped = axios.isAxiosError(err) ? (err.response?.data as { skipped?: unknown })?.skipped : undefined;
    return { kind: "none", skipped: Array.isArray(skipped) ? skipped.filter((s): s is string => typeof s === "string") : [] };
  }
  if (status === 400) return { kind: "message", text: apiMessage(err) ?? "Shiori did not accept this request." };
  if (status === 404) return { kind: "message", text: "One of these mailboxes is no longer connected. Close this window and reload the page to see what is left." };
  if (status === 0) return { kind: "message", text: "Could not reach Shiori. Check your connection and try again." };
  return { kind: "message", text: "Could not start processing. Try again in a moment." };
};

const MODES: Array<{ value: Mode; title: string; detail: string }> = [
  { value: "new", title: "New messages", detail: "Mail Shiori has not sorted yet." },
  { value: "range", title: "A date range", detail: "Every message from the days you choose." },
  { value: "bulk", title: "Everything", detail: "The whole mailbox. It is slow and runs after other work." },
];

const todayLocal = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

/** The first and last moment of a day the person chose, in their own time zone, as ISO strings for the API. */
const dayStart = (day: string) => new Date(`${day}T00:00:00`).toISOString();
const dayEnd = (day: string) => new Date(`${day}T23:59:59.999`).toISOString();

/** The backend refuses a named list of more than 20 mailboxes (400 "At most 20 connections at a time"). */
const MAX_NAMED = 20;

const checkbox = "size-4 shrink-0 accent-[var(--accent)]";
const row = "flex min-h-11 cursor-pointer items-center gap-3 rounded-control px-2 md:min-h-9 hover:bg-[color-mix(in_srgb,var(--text)_5%,transparent)]";

/**
 * Starts processing for all mailboxes or a chosen few (one job each) and shows each mailbox's progress, which goes on
 * after the window is closed. Mailboxes that need a reconnect, or are already running, cannot be picked and say why.
 */
const ProcessModal = ({ open, onClose, connections, colors }: Props) => {
  const appPath = useAppPath();
  const queryClient = useQueryClient();
  const accountId = useAuthStore((s) => s.user?.id);
  const jobs = useEmailStore((s) => s.jobs);
  const startJobs = useEmailStore((s) => s.startJobs);
  const formId = useId();
  const uid = useId();

  const [unpicked, setUnpicked] = useState<ReadonlySet<string>>(new Set());
  const [mode, setMode] = useState<Mode>("new");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [again, setAgain] = useState(false);
  const [tried, setTried] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<StartError | null>(null);
  const [started, setStarted] = useState<{ id: number; text: string; skipped: string[] } | null>(null);

  // Every time the window opens it starts fresh (changes are noticed while rendering, not in an effect).
  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) {
      setUnpicked(new Set());
      setMode("new");
      setFrom("");
      setTo("");
      setAgain(false);
      setTried(false);
      setError(null);
      setStarted(null);
    }
  }

  const selectable = connections.filter((c) => c.status === "active" && !isLive(jobs[c.id]));
  const picked = selectable.filter((c) => !unpicked.has(c.id));
  const allPicked = selectable.length > 0 && picked.length === selectable.length;

  const today = todayLocal();
  const fromProblem = tried && mode === "range" ? (!from ? "Choose the first day." : from > today ? "Choose a day that is not in the future." : undefined) : undefined;
  const toProblem =
    tried && mode === "range"
      ? !to
        ? "Choose the last day."
        : to > today
          ? "Choose a day that is not in the future."
          : from && to < from
            ? "The last day cannot be before the first."
            : undefined
      : undefined;
  // "last before first" belongs to the range as a whole; say it under "To", and keep the first field's own message.
  const rangeValid = mode !== "range" || (!!from && !!to && from <= to && to <= today && from <= today);

  const everyActive = connections.filter((c) => c.status === "active").length;
  // "all" only when nothing is left out: not for mailboxes that are busy (they are not part of this run).
  const sendAll = allPicked && picked.length === everyActive;
  const tooMany = !sendAll && picked.length > MAX_NAMED;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (submitting || picked.length === 0 || tooMany) return;
    setTried(true);
    if (!rangeValid) return;
    setSubmitting(true);
    setError(null);
    // Every mailbox chosen: leave connectionIds out, so the server takes the account's whole set (a named list is
    // capped at 20, the whole set is not). Otherwise name them.
    const connectionIds = sendAll ? undefined : picked.map((c) => c.id);
    try {
      let result: StartedJobs;
      if (mode === "range") result = await processCustom({ startDate: dayStart(from), endDate: dayEnd(to), includeProcessed: again, connectionIds });
      else if (mode === "bulk") result = await processBulk({ includeProcessed: again, connectionIds });
      else result = await processEmails(connectionIds);
      if (useAuthStore.getState().user?.id !== accountId) return; // signed out while it was starting
      const startedIds = result.jobs.map((j) => j.connectionId);
      startJobs(startedIds);
      // With connectionIds left out the server passes over mailboxes that need a reconnect and says which (`skipped`).
      const skippedConnections = (result.skipped ?? []).map((id) => connections.find((c) => c.id === id)).filter((c): c is Connection => !!c);
      const base = `Processing started for ${startedIds.length} ${startedIds.length === 1 ? "mailbox" : "mailboxes"}`;
      setStarted({
        id: (started?.id ?? 0) + 1,
        text: skippedConnections.length ? `${base}. Skipped, needs reconnect: ${skippedConnections.map((c) => c.address).join(", ")}` : base,
        skipped: skippedConnections.map((c) => c.id),
      });
      void queryClient.invalidateQueries({ queryKey: jobKeys.status(accountId) });
    } catch (err) {
      setError(startError(err));
    } finally {
      setSubmitting(false);
    }
  };

  const toggle = (id: string, on: boolean) =>
    setUnpicked((prev) => {
      const next = new Set(prev);
      if (on) next.delete(id);
      else next.add(id);
      return next;
    });

  const label = sendAll ? "Process all mailboxes" : `Process ${picked.length} ${picked.length === 1 ? "mailbox" : "mailboxes"}`;
  const hasJobs = connections.some((c) => jobs[c.id]);

  return (
    <Dialog
      open={open}
      onClose={onClose}
      size="lg"
      title="Process mailboxes"
      description="Shiori reads each chosen mailbox and sorts its mail into your labels."
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Close
          </Button>
          {selectable.length > 0 && (
            <Button type="submit" form={formId} loading={submitting} disabled={picked.length === 0 || tooMany} aria-describedby={tooMany ? `${formId}-cap` : undefined}>
              {submitting ? "Starting" : label}
            </Button>
          )}
        </>
      }
    >
      <div className="flex flex-col gap-5">
        <JobAnnouncer connections={connections} started={started} />
        {hasJobs && <JobProgress connections={connections} colors={colors} />}

        {started && started.skipped.length > 0 && (
          <Notice
            tone="warn"
            title={`${started.skipped.length} ${started.skipped.length === 1 ? "mailbox" : "mailboxes"} skipped: needs reconnect`}
            action={
              <LinkButton to={appPath("/settings")} size="sm" variant="secondary">
                Reconnect in Settings
              </LinkButton>
            }
          >
            <ul className="flex flex-wrap gap-1.5">
              {started.skipped.map((id) => {
                const c = connections.find((x) => x.id === id);
                return c ? (
                  <li key={id}>
                    <ConnectionChip connection={{ id: c.id, address: c.address, provider: c.provider, status: c.status }} colorIndex={colors[c.id] ?? 0} />
                  </li>
                ) : null;
              })}
            </ul>
          </Notice>
        )}

        {error?.kind === "none" && (
          <Notice
            tone="danger"
            title="None of the chosen mailboxes could be processed"
            action={
              <LinkButton to={appPath("/settings")} size="sm" variant="secondary">
                Reconnect in Settings
              </LinkButton>
            }
          >
            <p>These mailboxes need to be reconnected first:</p>
            <ul className="mt-1.5 flex flex-wrap gap-1.5">
              {error.skipped.map((id) => {
                const c = connections.find((x) => x.id === id);
                return c ? (
                  <li key={id}>
                    <ConnectionChip connection={{ id: c.id, address: c.address, provider: c.provider }} colorIndex={colors[c.id] ?? 0} />
                  </li>
                ) : null;
              })}
            </ul>
          </Notice>
        )}
        {error?.kind === "message" && (
          <Notice tone="danger" title="Processing did not start">
            {error.text}
          </Notice>
        )}

        {selectable.length === 0 && (
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-base text-muted">
              {connections.some((c) => c.status === "active")
                ? "Every connected mailbox is being processed right now."
                : "No mailbox can be processed until one is reconnected."}
            </p>
            {!connections.some((c) => c.status === "active") && (
              <LinkButton to={appPath("/settings")} size="sm" variant="secondary">
                Open Settings
              </LinkButton>
            )}
          </div>
        )}

        {selectable.length > 0 && (
        <form id={formId} onSubmit={(e) => void submit(e)} noValidate className="flex flex-col gap-5">
          <fieldset className="m-0 min-w-0 border-0 p-0">
            <legend className="mb-1 p-0 text-base font-medium text-ink">Mailboxes to process</legend>
            <label className={row}>
              <input
                type="checkbox"
                className={checkbox}
                checked={allPicked}
                disabled={selectable.length === 0}
                onChange={() => setUnpicked(allPicked ? new Set(selectable.map((c) => c.id)) : new Set())}
              />
              <span className="text-base font-medium text-ink">All mailboxes</span>
            </label>
            {tooMany && (
              <p id={`${formId}-cap`} className="px-2 pb-1 text-sm text-danger">
                At most {MAX_NAMED} mailboxes can be processed at a time. You have chosen {picked.length}: untick{" "}
                {picked.length - MAX_NAMED === 1 ? "one" : picked.length - MAX_NAMED}, or choose All mailboxes.
              </p>
            )}
            <ul className="mt-0.5 flex flex-col">
              {connections.map((c) => {
                const needsReconnect = c.status === "needs_reconnect";
                const running = isLive(jobs[c.id]);
                const disabled = needsReconnect || running;
                return (
                  <li key={c.id} className="flex flex-wrap items-center gap-x-3">
                    <label className={cn(row, disabled && "cursor-not-allowed hover:bg-transparent")}>
                      {/* A mailbox that cannot be picked shows why instead of an empty, greyed box (which has no contrast in the dark theme). */}
                      <input
                        type="checkbox"
                        className={disabled ? "sr-only" : checkbox}
                        checked={!disabled && !unpicked.has(c.id)}
                        disabled={disabled}
                        onChange={(e) => toggle(c.id, e.target.checked)}
                      />
                      {disabled &&
                        (needsReconnect ? (
                          <AlertTriangle size={16} strokeWidth={1.75} aria-hidden="true" className="shrink-0 text-warn" />
                        ) : (
                          <Clock size={16} strokeWidth={1.75} aria-hidden="true" className="shrink-0 text-muted" />
                        ))}
                      <ConnectionChip
                        connection={{ id: c.id, address: c.address, provider: c.provider, status: c.status }}
                        colorIndex={colors[c.id] ?? 0}
                      />
                    </label>
                    {needsReconnect && (
                      <LinkButton to={appPath("/settings")} size="sm" variant="ghost" className="text-accent">
                        Reconnect in Settings
                      </LinkButton>
                    )}
                    {running && <span className="text-sm text-muted">Processing now</span>}
                  </li>
                );
              })}
            </ul>
          </fieldset>

          <fieldset className="m-0 min-w-0 border-0 p-0">
            <legend className="mb-1 p-0 text-base font-medium text-ink">What to process</legend>
            <div className="flex flex-col">
              {MODES.map((m) => (
                <div key={m.value}>
                  <label className={row}>
                    <input
                      type="radio"
                      name={`${uid}-mode`}
                      className={checkbox}
                      checked={mode === m.value}
                      aria-describedby={`${uid}-${m.value}`}
                      onChange={() => setMode(m.value)}
                    />
                    <span className="text-base text-ink">{m.title}</span>
                  </label>
                  <p id={`${uid}-${m.value}`} className="-mt-1 pb-1 pl-9 text-sm text-muted">
                    {m.detail}
                  </p>
                </div>
              ))}
            </div>
          </fieldset>

          {mode === "range" && (
            <div className="flex flex-wrap items-start gap-3">
              <Field label="From" error={fromProblem} className="w-44">
                <Input type="date" value={from} max={to || today} onChange={(e) => setFrom(e.target.value)} />
              </Field>
              <Field label="To" error={toProblem} className="w-44">
                <Input type="date" value={to} min={from || undefined} max={today} onChange={(e) => setTo(e.target.value)} />
              </Field>
            </div>
          )}

          {mode !== "new" && (
            <label className={row}>
              <input type="checkbox" className={checkbox} checked={again} onChange={(e) => setAgain(e.target.checked)} />
              <span className="text-base text-ink">Process again messages that were already processed</span>
            </label>
          )}
        </form>
        )}
      </div>
    </Dialog>
  );
};

export default ProcessModal;
