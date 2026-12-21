import { Mail } from "lucide-react";
import Layout from "../../../shared/ui/layout/Layout";
import { cn } from "../../../shared/ui/cn";
import Button from "../../../shared/ui/components/Button";
import ConnectionChip from "../../../shared/ui/components/ConnectionChip";
import EmptyState from "../../../shared/ui/components/EmptyState";
import LinkButton from "../../../shared/ui/components/LinkButton";
import Notice from "../../../shared/ui/components/Notice";
import Panel from "../../../shared/ui/components/Panel";
import SectionHeader from "../../../shared/ui/components/SectionHeader";
import Skeleton from "../../../shared/ui/components/Skeleton";
import { absoluteTime, relativeTime } from "../../connections/format";
import { useConnectionColors, useConnections } from "../../connections/hooks/useConnections";
import ConnectionFilter from "../../email/components/ConnectionFilter";
import { useConnectionSelection } from "../../email/hooks/useConnectionSelection";
import { useDashboard, useMailboxCounts, useOverview } from "../hooks/useDashboard";
import { useAppPath } from "../../../plugin/useAppPath";

const Figure = ({ label, children, className }: { label: string; children: React.ReactNode; className?: string }) => (
  <div className={cn("flex flex-col gap-1 bg-surface px-4 py-3 sm:px-5 sm:py-4", className)}>
    <dt className="text-sm text-muted">{label}</dt>
    <dd className="m-0 text-2xl font-semibold text-ink">{children}</dd>
  </div>
);

const Dashboard = () => {
  const appPath = useAppPath();
  const connections = useConnections();
  const colors = useConnectionColors();
  const selection = useConnectionSelection();

  const list = connections.data ?? [];
  const ready = selection.ready && list.length > 0;
  const shown = selection.ids ? list.filter((c) => selection.ids?.includes(c.id)) : list;

  const dashboard = useDashboard(selection.ids, ready);
  const overview = useOverview(selection.ids, ready);
  const counts = useMailboxCounts(
    shown.map((c) => c.id),
    ready,
  );

  const data = dashboard.data;
  const labels = data?.labels ?? [];
  const total = data?.totalProcessed ?? 0;
  const skipped = (overview.data?.skipped ?? []).map((id) => list.find((c) => c.id === id)).filter((c) => !!c);

  return (
    <Layout>
      <SectionHeader as="h1" title="Dashboard" subtitle="What Shiori has sorted, across the mailboxes you choose." />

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

      {connections.data && list.length === 0 && (
        <EmptyState icon={Mail} title="Connect your first mailbox" action={<LinkButton to={appPath("/settings")}>Open Settings</LinkButton>}>
          Shiori reads and sorts the mail of a Gmail mailbox once you connect it. This page then shows what it did.
        </EmptyState>
      )}

      {list.length > 0 && (
        <div className="flex flex-col gap-6">
          <ConnectionFilter selection={selection} />

          {dashboard.isError ? (
            <Notice
              tone="danger"
              title="Could not load the totals"
              action={
                <Button size="sm" variant="secondary" onClick={() => void dashboard.refetch()}>
                  Load totals again
                </Button>
              }
            >
              Check your connection and try again.
            </Notice>
          ) : (
            <dl className="m-0 grid grid-cols-2 gap-px overflow-hidden rounded-panel border border-line bg-line lg:grid-cols-4">
              <Figure label="Processed">{data ? data.totalProcessed : <Skeleton className="h-8 w-16" />}</Figure>
              <Figure label="Processed today">{data ? data.processedToday : <Skeleton className="h-8 w-16" />}</Figure>
              <Figure label="Labels in use">{data ? data.activeLabels : <Skeleton className="h-8 w-16" />}</Figure>
              <Figure label="Waiting to be processed">
                {overview.data ? overview.data.totalUnprocessed : overview.isError ? <span className="text-base font-normal text-muted">Could not count</span> : <Skeleton className="h-8 w-16" />}
              </Figure>
            </dl>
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

          {data && total === 0 ? (
            <EmptyState icon={Mail} title="No messages processed yet" action={<LinkButton to={appPath("/emails")}>Go to Emails</LinkButton>}>
              Run processing from Emails and Shiori sorts the mail of {selection.ids ? "these mailboxes" : "your mailboxes"} into your labels. The counts show up here.
            </EmptyState>
          ) : (
            <div className="grid grid-cols-[minmax(0,1fr)] items-stretch gap-6 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
              <Panel title="By mailbox" description="Processed messages in each mailbox you are looking at.">
                <div className="-mx-5 -my-5 overflow-x-auto">
                  <table className="w-full border-collapse text-left text-base">
                    <caption className="sr-only">Processed messages by mailbox</caption>
                    <thead>
                      <tr className="border-b border-line text-sm text-muted">
                        <th scope="col" className="px-5 py-2.5 font-medium">
                          Mailbox
                        </th>
                        <th scope="col" className="px-3 py-2.5 text-right font-medium">
                          Processed
                        </th>
                        <th scope="col" className="px-3 py-2.5 text-right font-medium">
                          Today
                        </th>
                        <th scope="col" className="hidden px-5 py-2.5 text-right font-medium sm:table-cell">
                          Last processed
                        </th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-line">
                      {shown.map((c, i) => {
                        const q = counts[i];
                        return (
                          <tr key={c.id}>
                            <th scope="row" className="px-5 py-3 font-normal">
                              <ConnectionChip connection={{ id: c.id, address: c.address, provider: c.provider, status: c.status }} colorIndex={colors[c.id] ?? 0} />
                            </th>
                            <td className="px-3 py-3 text-right font-medium text-ink">{q?.data ? q.data.totalProcessed : q?.isError ? "–" : <Skeleton className="ml-auto h-4 w-8" />}</td>
                            <td className="px-3 py-3 text-right text-muted">{q?.data ? q.data.processedToday : q?.isError ? "–" : <Skeleton className="ml-auto h-4 w-6" />}</td>
                            <td className="hidden px-5 py-3 text-right text-sm text-muted sm:table-cell">
                              {c.lastProcessedAt ? (
                                <time dateTime={c.lastProcessedAt} title={absoluteTime(c.lastProcessedAt)}>
                                  {relativeTime(c.lastProcessedAt)}
                                </time>
                              ) : (
                                "Never"
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </Panel>

              <Panel title="Labels" description="How the processed messages were sorted.">
                {!data ? (
                  <Skeleton className="h-40" />
                ) : (
                  <ul aria-label="Messages by label" className="flex flex-col gap-4">
                    {labels.map((l) => {
                      const percent = total > 0 ? Math.round((l.count / total) * 100) : 0;
                      return (
                        <li key={l.category ?? "uncategorized"}>
                          <div className="flex items-baseline justify-between gap-3 text-base">
                            <span className="min-w-0 truncate font-medium capitalize text-ink">{l.category ?? "Uncategorized"}</span>
                            <span className="shrink-0 text-muted">
                              {l.count} <span className="text-sm text-faint">({percent}%)</span>
                            </span>
                          </div>
                          <div aria-hidden="true" data-testid="label-bar" className="mt-1.5 h-2 overflow-hidden rounded-full bg-line">
                            <div className="h-full rounded-full bg-accent" style={{ width: `${Math.max(percent, l.count > 0 ? 2 : 0)}%` }} />
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </Panel>
            </div>
          )}
        </div>
      )}
    </Layout>
  );
};

export default Dashboard;
