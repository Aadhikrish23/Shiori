import { Archive, Mail, Play } from "lucide-react";
import { useState } from "react";
import { cn } from "../../../shared/ui/cn";
import Layout from "../../../shared/ui/layout/Layout";
import Button from "../../../shared/ui/components/Button";
import EmptyState from "../../../shared/ui/components/EmptyState";
import LinkButton from "../../../shared/ui/components/LinkButton";
import DismissButton from "../../../shared/ui/components/DismissButton";
import Notice from "../../../shared/ui/components/Notice";
import SectionHeader from "../../../shared/ui/components/SectionHeader";
import Skeleton from "../../../shared/ui/components/Skeleton";
import type { EmailListItem } from "../../../services/emailService";
import { useEmailStore } from "../../../store/emailStore";
import { absoluteTime, relativeTime } from "../../connections/format";
import { useConnectionColors, useConnections } from "../../connections/hooks/useConnections";
import ActionNotice from "../components/ActionNotice";
import ArchiveNoiseDialog from "../components/ArchiveNoiseDialog";
import ConnectionFilter from "../components/ConnectionFilter";
import EmailDrawer from "../components/EmailDrawer";
import EmailFilters from "../components/EmailFilters";
import EmailRow from "../components/EmailRow";
import JobAnnouncer from "../components/JobAnnouncer";
import JobProgress from "../components/JobProgress";
import MailboxStatus from "../components/MailboxStatus";
import PanelToggle from "../components/PanelToggle";
import Pagination from "../components/Pagination";
import ProcessModal from "../components/ProcessModal";
import { useConnectionSelection } from "../hooks/useConnectionSelection";
import { toListParams, useEmailFilters } from "../hooks/useEmailFilters";
import { useEmailList, useEmailStats } from "../hooks/useEmailList";
import { useJobStatusSync } from "../hooks/useJobs";
import { messageKey, useMessageActions } from "../hooks/useMessageActions";
import type { ActionFailure, MessageAction } from "../hooks/useMessageActions";
import { useAppPath } from "../../../plugin/useAppPath";

const SkeletonList = () => (
  <div role="status" className="divide-y divide-line">
    <span className="sr-only">Loading messages</span>
    {Array.from({ length: 6 }, (_, i) => (
      <div key={i} className="space-y-2 px-4 py-3">
        <Skeleton className="h-4 w-2/5" />
        <Skeleton className="h-3.5 w-1/4" />
        <Skeleton className="h-5 w-3/5" />
      </div>
    ))}
  </div>
);

const Emails = () => {
  const appPath = useAppPath();
  const connections = useConnections();
  const colors = useConnectionColors();
  const selection = useConnectionSelection();
  const { filters, update, clear, active } = useEmailFilters();
  useJobStatusSync();

  const connectionList = connections.data ?? [];
  const params = toListParams(filters, selection.ids);
  const ready = selection.ready && connectionList.length > 0;
  const list = useEmailList(params, ready);
  const stats = useEmailStats(selection.ids, ready);
  const { perform, isBusy } = useMessageActions();

  // Under 640 px the mailbox strip and the filters sit behind two toggles, so the first message is on the first screen.
  const [panels, setPanels] = useState({ mailboxes: false, filters: false });
  const phoneOnly = (open: boolean) => (open ? undefined : "max-sm:hidden");
  const needsReconnect = connectionList.filter((c) => c.status === "needs_reconnect").length;
  const filterCount = [filters.label, filters.action, filters.type].filter(Boolean).length;
  const [processing, setProcessing] = useState(false);
  const [archiving, setArchiving] = useState(false);
  const [opened, setOpened] = useState<EmailListItem | null>(null);
  const [failure, setFailure] = useState<ActionFailure | null>(null);
  const [archived, setArchived] = useState<{ archived: number; skipped: number } | null>(null);
  const anyJob = useEmailStore((s) => connectionList.some((c) => s.jobs[c.id]));

  const rowAction = async (email: EmailListItem, action: MessageAction) => {
    setFailure(null);
    const result = await perform(email, action);
    if (!result) return;
    if (result.ok) {
      setOpened((o) => (o && messageKey(o) === messageKey(email) ? result.item : o));
    } else setFailure(result.failure);
  };

  const scope = selection.ids ? connectionList.filter((c) => selection.ids?.includes(c.id)) : [];
  const page = list.data;

  let body;
  if (connections.isPending || (ready && list.isPending)) body = <SkeletonList />;
  else if (connections.isError) {
    body = (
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
    );
  } else if (list.isError) {
    body = (
      <Notice
        tone="danger"
        title="Could not load your messages"
        action={
          <Button size="sm" variant="secondary" onClick={() => void list.refetch()}>
            Load messages again
          </Button>
        }
      >
        Check your connection and try again.
      </Notice>
    );
  } else if (page && page.data.length === 0) {
    body = active ? (
      <EmptyState
        icon={Mail}
        title="No messages match these filters"
        action={
          <Button variant="secondary" onClick={clear}>
            Clear filters
          </Button>
        }
      >
        Try other filters, or look at all mailboxes.
      </EmptyState>
    ) : (
      <EmptyState
        icon={Mail}
        title="No messages processed yet"
      >
        Use Process mailboxes above and Shiori sorts the mail of {selection.ids ? "these mailboxes" : "your mailboxes"} into your labels. Every message will say which mailbox it came from.
      </EmptyState>
    );
  } else if (page) {
    body = (
      <ul aria-label="Messages" className="divide-y divide-line">
        {page.data.map((email) => (
          <EmailRow
            key={messageKey(email)}
            email={email}
            colorIndex={colors[email.connectionId] ?? 0}
            busy={isBusy(email)}
            onOpen={setOpened}
            onAction={(e, action) => void rowAction(e, action)}
          />
        ))}
      </ul>
    );
  }

  return (
    <Layout>
      <SectionHeader
        as="h1"
        title="Emails"
        subtitle="Everything Shiori has sorted, from all your mailboxes in one list."
        right={
          connectionList.length > 0 ? (
            <div className="grid w-full grid-cols-2 gap-2 sm:flex sm:w-auto">
              <Button variant="secondary" onClick={() => setArchiving(true)}>
                <Archive size={16} strokeWidth={1.75} aria-hidden="true" />
                Archive noise
              </Button>
              <Button onClick={() => setProcessing(true)}>
                <Play size={16} strokeWidth={1.75} aria-hidden="true" />
                Process mailboxes
              </Button>
            </div>
          ) : undefined
        }
      />

      {connections.data && connectionList.length === 0 ? (
        <EmptyState
          icon={Mail}
          title="Connect your first mailbox"
          action={
            <LinkButton to={appPath("/settings")}>Open Settings</LinkButton>
          }
        >
          Shiori reads and sorts the mail of a Gmail mailbox once you connect it. Every message will say which mailbox it came from.
        </EmptyState>
      ) : (
        <div className="flex flex-col gap-5">
          {failure && <ActionNotice failure={failure} onDismiss={() => setFailure(null)} />}
          {archived && (
            <Notice
              tone="ok"
              title={`Archived ${archived.archived} ${archived.archived === 1 ? "message" : "messages"}`}
              action={<DismissButton onClick={() => setArchived(null)} />}
            >
              {archived.skipped > 0 ? `${archived.skipped} no longer exist in Gmail and were only marked here.` : "Mailboxes that need a reconnect were left alone."}
            </Notice>
          )}

          {!processing && anyJob && (
            <div className="rounded-panel border border-line bg-surface p-4">
              <JobAnnouncer connections={connectionList} />
              <JobProgress connections={connectionList} colors={colors} />
            </div>
          )}

          <div className="grid grid-cols-2 gap-2 sm:hidden">
            <PanelToggle
              controls="emails-panel-mailboxes"
              open={panels.mailboxes}
              onToggle={() => setPanels((p) => ({ ...p, mailboxes: !p.mailboxes }))}
              label="Mailboxes"
              summary={selection.ids ? `${selection.ids.length} of ${connectionList.length}` : "All"}
              warning={needsReconnect > 0 ? `${needsReconnect} ${needsReconnect === 1 ? "needs" : "need"} reconnect` : undefined}
            />
            <PanelToggle
              controls="emails-panel-filters"
              open={panels.filters}
              onToggle={() => setPanels((p) => ({ ...p, filters: !p.filters }))}
              label="Filters"
              summary={filterCount ? `${filterCount} on` : "None"}
            />
          </div>

          <div id="emails-panel-mailboxes" className={cn("flex flex-col gap-5", phoneOnly(panels.mailboxes))}>
            <ConnectionFilter selection={selection} />
          </div>

          <div className="flex flex-col gap-3">
            <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2">
              <div id="emails-panel-filters" className={cn("w-full sm:w-auto", phoneOnly(panels.filters))}>
                <EmailFilters filters={filters} onChange={update} />
              </div>
              <div role="group" aria-label="Totals" className="flex flex-wrap gap-x-5 gap-y-1 text-sm text-muted">
                {stats.data && (
                  <>
                    <p>
                      <span className="font-semibold text-ink">{stats.data.totalProcessed}</span> processed
                    </p>
                    <p>
                      <span className="font-semibold text-ink">{stats.data.processedToday}</span> today
                    </p>
                    <p>
                      {stats.data.lastProcessedAt ? (
                        <>
                          Last processed{" "}
                          <time dateTime={stats.data.lastProcessedAt} title={absoluteTime(stats.data.lastProcessedAt)}>
                            {relativeTime(stats.data.lastProcessedAt)}
                          </time>
                        </>
                      ) : (
                        "Nothing processed yet"
                      )}
                    </p>
                  </>
                )}
              </div>
            </div>
          </div>

          <div>
            {body && (
              <div className={page && page.data.length > 0 ? "overflow-hidden rounded-panel border border-line bg-surface" : undefined}>{body}</div>
            )}
            <Pagination pagination={page?.pagination} onPageChange={(next) => update({ page: next })} />
          </div>

          {/* When each mailbox next runs: worth having, but below the mail. */}
          <div className={phoneOnly(panels.mailboxes)}>
            <MailboxStatus />
          </div>
        </div>
      )}

      <ProcessModal open={processing} onClose={() => setProcessing(false)} connections={connectionList} colors={colors} />
      <ArchiveNoiseDialog open={archiving} scope={scope} colors={colors} onClose={() => setArchiving(false)} onDone={setArchived} />
      <EmailDrawer
        email={opened}
        colorIndex={opened ? (colors[opened.connectionId] ?? 0) : 0}
        onClose={() => setOpened(null)}
        onUpdate={setOpened}
      />
    </Layout>
  );
};

export default Emails;
