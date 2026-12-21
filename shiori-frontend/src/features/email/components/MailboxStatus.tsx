import { useConnectionColors, useConnections } from "../../connections/hooks/useConnections";
import { absoluteTime, relativeTime } from "../../connections/format";
import Badge from "../../../shared/ui/components/Badge";
import ConnectionChip from "../../../shared/ui/components/ConnectionChip";
import LinkButton from "../../../shared/ui/components/LinkButton";
import type { Connection } from "../../../services/connectionService";
import { nextRun } from "../lib/nextRun";
import { useAppPath } from "../../../plugin/useAppPath";

const RunBadge = ({ connection }: { connection: Connection }) => {
  if (connection.isRunning || connection.schedule.isRunning) return <Badge tone="accent">Running</Badge>;
  if (!connection.schedule.enabled) return <Badge tone="neutral">Disabled</Badge>;
  return <Badge tone="ok">Idle</Badge>;
};

const NextRunText = ({ connection }: { connection: Connection }) => {
  const next = nextRun(connection);
  switch (next.kind) {
    case "off":
      return <span>Not scheduled</span>;
    case "running":
      return <span>Running now</span>;
    case "due":
      return <span>Next run due now</span>;
    case "at":
      return (
        <span>
          Next run <time dateTime={next.at.toISOString()} title={absoluteTime(next.at.toISOString())}>{relativeTime(next.at.toISOString())}</time>
        </span>
      );
  }
};

/**
 * One compact line per mailbox: whether it runs on its own (Running, Idle or Disabled), when it runs next and when it
 * last did. It only reports; the schedule is edited in Settings.
 */
const MailboxStatus = () => {
  const appPath = useAppPath();
  const { data: connections } = useConnections();
  const colors = useConnectionColors();
  if (!connections || connections.length === 0) return null;

  return (
    <section aria-labelledby="mailbox-status-heading" className="rounded-panel border border-line bg-surface">
      <header className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 border-b border-line px-4 py-2">
        <div className="flex flex-wrap items-baseline gap-x-3">
          <h2 id="mailbox-status-heading" className="text-md">
            Mailboxes
          </h2>
          <p className="text-sm text-muted">Next runs are approximate.</p>
        </div>
        <LinkButton to={appPath("/settings")} variant="ghost" size="sm" className="-ml-3 text-accent sm:ml-0 sm:-mr-3">
          Manage in Settings
        </LinkButton>
      </header>
      <ul className="divide-y divide-line">
        {connections.map((c) => (
          <li key={c.id} className="flex flex-wrap items-center gap-x-4 gap-y-1.5 px-4 py-2.5 text-sm">
            <div className="min-w-0 max-w-full sm:basis-64">
              <ConnectionChip
                connection={{ id: c.id, address: c.address, provider: c.provider, status: c.status }}
                colorIndex={colors[c.id] ?? 0}
              />
            </div>
            {c.status === "needs_reconnect" ? (
              <>
                <span className="text-muted">Not processed until it is reconnected.</span>
                <LinkButton to={appPath("/settings")} size="sm" variant="secondary" aria-label={`Reconnect ${c.address}`} className="sm:ml-auto">
                  Reconnect
                </LinkButton>
              </>
            ) : (
              <>
                <RunBadge connection={c} />
                <span className="text-muted">
                  <NextRunText connection={c} />
                </span>
                <span className="text-muted sm:ml-auto">
                  {c.lastProcessedAt ? (
                    <>
                      Last processed{" "}
                      <time dateTime={c.lastProcessedAt} title={absoluteTime(c.lastProcessedAt)}>
                        {relativeTime(c.lastProcessedAt)}
                      </time>
                    </>
                  ) : (
                    "Not processed yet"
                  )}
                </span>
              </>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
};

export default MailboxStatus;
