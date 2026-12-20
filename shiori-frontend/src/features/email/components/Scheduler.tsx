import { Check } from "lucide-react";
import { useId, useState } from "react";
import type { FormEvent } from "react";
import { apiMessage, apiStatus } from "../../connections/apiError";
import { useConnectionSchedule, useSaveSchedule } from "../../connections/hooks/useConnectionSchedule";
import Button from "../../../shared/ui/components/Button";
import { Input, Select } from "../../../shared/ui/components/Field";
import Notice from "../../../shared/ui/components/Notice";
import Skeleton from "../../../shared/ui/components/Skeleton";
import type { ScheduleView } from "../../../services/connectionService";
import type { ScheduleUpdate } from "../../../services/scheduleService";

type Unit = "minutes" | "hours" | "days";

// The server accepts intervalMinutes 1..10080. A daily run happens every day: the backend ignores dailyInterval, so it is
// always shown as 1 and sent as 1. The daily time is read on a UTC+05:30 clock, whatever the viewer's own clock says.
const MAX: Record<Unit, number> = { minutes: 10080, hours: 168, days: 1 };
const DAILY_HINT = "Daily runs happen every day.";
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

interface Draft {
  enabled: boolean;
  unit: Unit;
  amount: string;
  time: string;
}

const toDraft = (s: ScheduleView): Draft => {
  if (s.type === "daily") return { enabled: s.enabled, unit: "days", amount: "1", time: s.dailyTime };
  const wholeHours = s.intervalMinutes >= 60 && s.intervalMinutes % 60 === 0;
  return {
    enabled: s.enabled,
    unit: wholeHours ? "hours" : "minutes",
    amount: String(wholeHours ? s.intervalMinutes / 60 : s.intervalMinutes),
    time: s.dailyTime,
  };
};

/** What would be sent, or what is wrong. Switched off sends only `enabled: false`. */
const check = (d: Draft): { update?: ScheduleUpdate; amountError?: string; timeError?: string } => {
  if (!d.enabled) return { update: { enabled: false } };
  if (d.unit === "days") {
    if (!TIME_RE.test(d.time)) return { timeError: "Enter a time like 09:30." };
    return { update: { enabled: true, type: "daily", dailyInterval: 1, dailyTime: d.time } };
  }
  const n = /^\d+$/.test(d.amount.trim()) ? Number(d.amount) : NaN;
  const amountError =
    Number.isInteger(n) && n >= 1 && n <= MAX[d.unit] ? undefined : `Enter a whole number of ${d.unit} from 1 to ${MAX[d.unit]}.`;
  if (amountError) return { amountError };
  return { update: { enabled: true, type: "interval", intervalMinutes: d.unit === "hours" ? n * 60 : n } };
};

interface FormProps {
  connectionId: string;
  schedule: ScheduleView;
  onGone?: () => void;
}

const ScheduleForm = ({ connectionId, schedule, onGone }: FormProps) => {
  const [draft, setDraft] = useState<Draft>(() => toDraft(schedule));
  // Fresh data from the server (a refetch, or this form's own save) replaces the draft unless the person has edited it.
  const [seen, setSeen] = useState(schedule);
  if (seen !== schedule) {
    setSeen(schedule);
    if (JSON.stringify(draft) === JSON.stringify(toDraft(seen))) setDraft(toDraft(schedule));
  }
  const [tried, setTried] = useState(false);
  const [saved, setSaved] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const save = useSaveSchedule(connectionId);
  const uid = useId();

  // While saving the controls ignore input but keep focus (a disabled control would drop it, e.g. Enter in "Every").
  const saving = save.isPending;
  const edit = (patch: Partial<Draft>) => {
    if (saving) return;
    setDraft((d) => {
      const next = { ...d, ...patch };
      // "days" has no count to choose; going back to minutes or hours starts from 1 rather than a stale number.
      if (patch.unit && patch.unit !== d.unit && (patch.unit === "days" || d.unit === "days")) next.amount = "1";
      return next;
    });
    setSaved(false);
    setFailure(null);
  };

  const problems = check(draft);
  const showAmountError = tried ? problems.amountError : undefined;
  const showTimeError = tried ? problems.timeError : undefined;

  const submit = (e: FormEvent) => {
    e.preventDefault();
    setTried(true);
    setFailure(null);
    if (!problems.update) return;
    save.mutate(problems.update, {
      onSuccess: () => setSaved(true),
      onError: (err) => {
        const status = apiStatus(err);
        if (status === 404) return onGone?.();
        if (status === 400) return setFailure(apiMessage(err) ?? "The server did not accept this schedule.");
        if (status === 0) return setFailure("Could not reach Shiori. Check your connection and save again.");
        setFailure("Could not save the schedule. Try again.");
      },
    });
  };

  const off = !draft.enabled;
  const daily = draft.unit === "days";

  return (
    <form onSubmit={submit} noValidate className="flex flex-col gap-4">
      <fieldset className="flex min-w-0 flex-col gap-4 border-0 p-0">
        <label className="flex min-h-11 cursor-pointer items-center gap-3 text-base text-ink md:min-h-9">
          <input
            type="checkbox"
            checked={draft.enabled}
            aria-disabled={saving || undefined}
            onChange={(e) => edit({ enabled: e.target.checked })}
            className="size-[18px] shrink-0 accent-[var(--accent)]"
          />
          Process this mailbox automatically
        </label>

        <div className="flex flex-wrap items-start gap-x-3 gap-y-4">
          <div className="flex w-28 flex-col gap-1.5">
            <label htmlFor={`${uid}-amount`} className="text-base font-medium text-ink">
              Every
            </label>
            <Input
              id={`${uid}-amount`}
              inputMode="numeric"
              autoComplete="off"
              value={daily ? "1" : draft.amount}
              disabled={off || daily}
              readOnly={saving}
              aria-invalid={showAmountError ? true : undefined}
              aria-describedby={showAmountError ? `${uid}-amount-error` : daily ? `${uid}-daily-hint` : undefined}
              onChange={(e) => edit({ amount: e.target.value })}
            />
          </div>
          <div className="flex w-32 flex-col gap-1.5">
            <label htmlFor={`${uid}-unit`} className="text-base font-medium text-ink">
              Unit
            </label>
            <Select id={`${uid}-unit`} value={draft.unit} disabled={off} aria-disabled={saving || undefined} onChange={(e) => edit({ unit: e.target.value as Unit })}>
              <option value="minutes">minutes</option>
              <option value="hours">hours</option>
              <option value="days">day</option>
            </Select>
          </div>
          {daily && (
            <div className="flex w-48 flex-col gap-1.5">
              <label htmlFor={`${uid}-time`} className="text-base font-medium text-ink">
                Run at (IST, UTC+05:30)
              </label>
              <Input
                id={`${uid}-time`}
                type="time"
                value={draft.time}
                disabled={off}
                readOnly={saving}
                aria-invalid={showTimeError ? true : undefined}
                aria-describedby={showTimeError ? `${uid}-time-error` : undefined}
                onChange={(e) => edit({ time: e.target.value })}
              />
            </div>
          )}
        </div>
        {daily && (
          <p id={`${uid}-daily-hint`} className="-mt-2 text-sm text-muted">
            {DAILY_HINT} The time is India Standard Time (UTC+05:30), not your local time.
          </p>
        )}
        {/* Errors sit under the whole row, so they get the full width instead of the width of one field. */}
        {showAmountError && (
          <p id={`${uid}-amount-error`} className="-mt-2 text-sm text-danger">
            {showAmountError}
          </p>
        )}
        {showTimeError && (
          <p id={`${uid}-time-error`} className="-mt-2 text-sm text-danger">
            {showTimeError}
          </p>
        )}
      </fieldset>

      {failure && <Notice tone="danger" title="Schedule not saved">{failure}</Notice>}

      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" size="sm" loading={save.isPending}>
          {save.isPending ? "Saving schedule" : "Save schedule"}
        </Button>
        <p role="status" className="inline-flex items-center gap-1.5 text-sm text-ok">
          {saved && (
            <>
              <Check size={16} strokeWidth={1.75} aria-hidden="true" />
              Schedule saved
            </>
          )}
        </p>
      </div>
    </form>
  );
};

interface Props {
  connectionId: string;
  /** Called when the server says this mailbox is gone (404), so the list can drop it. */
  onGone?: () => void;
}

/** The schedule of one mailbox: loads GET /schedule/:connectionId, saves with PUT, and says plainly when it is saved. */
const Scheduler = ({ connectionId, onGone }: Props) => {
  const { data, isPending, isError, refetch, error } = useConnectionSchedule(connectionId);

  if (isPending) {
    return (
      <div role="status" aria-label="Loading schedule">
        <Skeleton className="h-24" />
      </div>
    );
  }
  if (isError) {
    return apiStatus(error) === 404 ? (
      <Notice
        tone="warn"
        title="This mailbox is no longer connected"
        action={
          <Button size="sm" variant="secondary" onClick={() => onGone?.()}>
            Reload list
          </Button>
        }
      >
        Reload the list to see what is left.
      </Notice>
    ) : (
      <Notice
        tone="danger"
        title="Could not load the schedule"
        action={
          <Button size="sm" variant="secondary" onClick={() => void refetch()}>
            Load schedule again
          </Button>
        }
      >
        Check your connection and try again.
      </Notice>
    );
  }
  return <ScheduleForm connectionId={connectionId} schedule={data} onGone={onGone} />;
};

export default Scheduler;
