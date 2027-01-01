import { Mail } from "lucide-react";
import { useState } from "react";
import Layout from "../../../shared/ui/layout/Layout";
import Button from "../../../shared/ui/components/Button";
import ConnectionChip from "../../../shared/ui/components/ConnectionChip";
import DismissButton from "../../../shared/ui/components/DismissButton";
import EmptyState from "../../../shared/ui/components/EmptyState";
import LinkButton from "../../../shared/ui/components/LinkButton";
import Notice from "../../../shared/ui/components/Notice";
import Skeleton from "../../../shared/ui/components/Skeleton";
import { relativeTime } from "../../connections/format";
import { useConnectionColors, useConnections } from "../../connections/hooks/useConnections";
import ArchiveNoiseDialog from "../../email/components/ArchiveNoiseDialog";
import ConnectionFilter from "../../email/components/ConnectionFilter";
import EmailDrawer from "../../email/components/EmailDrawer";
import { useConnectionSelection } from "../../email/hooks/useConnectionSelection";
import { useEmailList, useEmailStats } from "../../email/hooks/useEmailList";
import type { EmailListItem } from "../../../services/emailService";
import FirstRun from "../components/FirstRun";
import MailRows from "../components/MailRows";
import SortedBar from "../components/SortedBar";
import { useDashboard, useOverview } from "../hooks/useDashboard";
import { senderName } from "../senderName";
import { useAppPath } from "../../../plugin/useAppPath";

const SHOWN = 5;
const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

const Dashboard = () => {
  const appPath = useAppPath();
  const connections = useConnections();
  const colors = useConnectionColors();
  const selection = useConnectionSelection();
  const [opened, setOpened] = useState<EmailListItem | null>(null);
  const [archiving, setArchiving] = useState(false);
  const [archived, setArchived] = useState<{ archived: number; skipped: number } | null>(null);

  const list = connections.data ?? [];
  const ready = selection.ready && list.length > 0;
  const scope = selection.ids ? list.filter((c) => selection.ids?.includes(c.id)) : [];

  const dashboard = useDashboard(selection.ids, ready);
  const overview = useOverview(selection.ids, ready);
  const stats = useEmailStats(selection.ids, ready);
  const base = { connectionIds: selection.ids, limit: SHOWN };
  const needs = useEmailList({ ...base, action: "needs_action" }, ready);
  const waiting = useEmailList({ ...base, action: "waiting" }, ready);
  const noise = useEmailList({ ...base, action: "noise", inInbox: true }, ready);

  const data = dashboard.data;
  const total = data?.totalProcessed ?? 0;
  const skipped = (overview.data?.skipped ?? []).map((id) => list.find((c) => c.id === id)).filter((c) => !!c);
  const needCount = needs.data?.pagination.total;
  const waitCount = waiting.data?.pagination.total ?? 0;
  const noiseCount = noise.data?.pagination.total ?? 0;
  const noiseFrom = [...new Set((noise.data?.data ?? []).map((e) => senderName(e.from)))].slice(0, 3);
  const inEmails = (action: string) =>
    appPath(`/emails?action=${action}${selection.ids ? `&connectionIds=${selection.ids.join(",")}` : ""}`);

  const firstRun = !!connections.data && list.length === 0;
  const headline = firstRun
    ? "Set up Shiori"
    : needCount === undefined || total === 0
      ? "Your mail"
      : needCount === 0
        ? "Nothing needs you"
        : count(needCount, "message needs you", "messages need you");
  const unsorted = overview.data?.totalUnprocessed ?? 0;

  const section = (title: string, action: string, emails: EmailListItem[], all: number) => (
    <section aria-labelledby={`${action}-heading`}>
      <div className="mb-2 flex flex-wrap items-baseline justify-between gap-2">
        <h2 id={`${action}-heading`} className="text-lg text-ink">
          {title} <span className="font-sans text-base font-normal text-muted">{all}</span>
        </h2>
        <LinkButton to={inEmails(action)} variant="ghost" size="sm" className="text-accent" aria-label={`Open ${title} in Emails`}>
          Open in Emails
        </LinkButton>
      </div>
      <MailRows label={title} emails={emails} colors={colors} onOpen={setOpened} />
    </section>
  );

  return (
    <Layout>
      <h1 className="sr-only">Dashboard</h1>
      <div className="mb-6 flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
        <div>
          <p className="font-serif text-xl font-semibold text-ink">{headline}</p>
          <p className="text-base text-muted">
            {firstRun
              ? "A few steps to your first sorted message."
              : [
                  waitCount > 0 ? `${count(waitCount, "is", "are")} waiting on someone else.` : "",
                  unsorted > 0 ? `${count(unsorted, "new message is", "new messages are")} waiting to be sorted.` : "",
                ]
                  .filter(Boolean)
                  .join(" ") || "What Shiori has sorted, across the mailboxes you choose."}
          </p>
        </div>
        {ready && (
          <div className="flex flex-wrap items-center gap-3">
            {stats.data?.lastProcessedAt && <span className="text-sm text-muted">Sorted {relativeTime(stats.data.lastProcessedAt)}</span>}
            <LinkButton to={appPath("/emails")}>Process mail</LinkButton>
          </div>
        )}
      </div>

      {connections.isPending && (
        <div role="status" className="space-y-3">
          <span className="sr-only">Loading mailboxes</span>
          <Skeleton className="h-24" />
          <Skeleton className="h-48" />
        </div>
      )}

      {connections.isError && (
        <Notice
          tone="danger"
          title="Could not load your mailboxes"
          action={
            <Button size="sm" variant="secondary" onClick={() => void connections.refetch()}>
              Load mailboxes again
            </Button>
          }
        >
          Check your connection and try again.
        </Notice>
      )}

      {firstRun && <FirstRun />}

      {list.length > 0 && (
        <div className="flex flex-col gap-6">
          <ConnectionFilter selection={selection} />

          {archived && (
            <Notice tone="ok" title={`Archived ${count(archived.archived, "message", "messages")}`} action={<DismissButton onClick={() => setArchived(null)} />}>
              {archived.skipped > 0 ? `${archived.skipped} no longer exist in Gmail and were only marked here.` : "Mailboxes that need a reconnect were left alone."}
            </Notice>
          )}

          {skipped.length > 0 && (
            <Notice
              tone="warn"
              title="Some mailboxes could not be counted"
              action={
                <LinkButton to={appPath("/settings")} size="sm" variant="secondary">
                  Reconnect in Settings
                </LinkButton>
              }
            >
              <p>These need to be reconnected, so their waiting mail is not in the number above:</p>
              <ul className="mt-1.5 flex flex-wrap gap-1.5">
                {skipped.map((c) => (
                  <li key={c.id}>
                    <ConnectionChip connection={{ id: c.id, address: c.address, provider: c.provider, status: c.status }} colorIndex={colors[c.id] ?? 0} />
                  </li>
                ))}
              </ul>
            </Notice>
          )}

          {dashboard.isError || needs.isError ? (
            <Notice
              tone="danger"
              title="Could not load the totals"
              action={
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => {
                    void dashboard.refetch();
                    void needs.refetch();
                  }}
                >
                  Load totals again
                </Button>
              }
            >
              Check your connection and try again.
            </Notice>
          ) : !data || !needs.data ? (
            <Skeleton className="h-48" />
          ) : total === 0 ? (
            <EmptyState icon={Mail} title="No messages processed yet" action={<LinkButton to={appPath("/emails")}>Go to Emails</LinkButton>}>
              Run processing from Emails and Shiori sorts the mail of {selection.ids ? "these mailboxes" : "your mailboxes"} into your labels.
            </EmptyState>
          ) : (
            <>
              {needs.data.data.length > 0 && section("Needs you", "needs_action", needs.data.data, needCount ?? 0)}
              {waiting.data && waiting.data.data.length > 0 && section("Waiting on others", "waiting", waiting.data.data, waitCount)}
              {noiseCount > 0 && (
                <section aria-labelledby="noise-heading" className="flex flex-wrap items-center justify-between gap-3 rounded-panel border border-line bg-surface px-5 py-4">
                  <div className="min-w-0">
                    <h2 id="noise-heading" className="text-md text-ink">
                      {count(noiseCount, "noise message is", "noise messages are")} still in your inbox
                    </h2>
                    <p className="text-base text-muted">From {noiseFrom.join(", ")}. Archiving keeps them in Gmail's All Mail.</p>
                  </div>
                  <Button variant="secondary" onClick={() => setArchiving(true)}>
                    Archive noise
                  </Button>
                </section>
              )}
              <SortedBar labels={data.labels} />
            </>
          )}
        </div>
      )}

      <ArchiveNoiseDialog open={archiving} scope={scope} colors={colors} onClose={() => setArchiving(false)} onDone={setArchived} />
      <EmailDrawer email={opened} colorIndex={opened ? (colors[opened.connectionId] ?? 0) : 0} onClose={() => setOpened(null)} onUpdate={setOpened} />
    </Layout>
  );
};

export default Dashboard;
