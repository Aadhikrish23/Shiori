import { Plus, Tags } from "lucide-react";
import { useState } from "react";
import Layout from "../../../shared/ui/layout/Layout";
import Button from "../../../shared/ui/components/Button";
import EmptyState from "../../../shared/ui/components/EmptyState";
import Notice from "../../../shared/ui/components/Notice";
import SectionHeader from "../../../shared/ui/components/SectionHeader";
import Skeleton from "../../../shared/ui/components/Skeleton";
import type { Label } from "../../../services/labelService";
import { useConnectionColors, useConnections } from "../../connections/hooks/useConnections";
import DeleteLabelDialog from "../components/DeleteLabelDialog";
import LabelCard from "../components/LabelCard";
import LabelFormDialog from "../components/LabelFormDialog";
import { useLabels } from "../hooks/useLabels";
import { useDashboard } from "../../dashboard/hooks/useDashboard";

const Labels = () => {
  const labels = useLabels();
  const connections = useConnections();
  const colors = useConnectionColors();
  const sorted = useDashboard(undefined, true).data?.labels;
  // `undefined` is closed, `null` is a new label, a Label is being edited.
  const [editing, setEditing] = useState<Label | null | undefined>(undefined);
  const [deleting, setDeleting] = useState<Label | null>(null);

  const list = labels.data ?? [];
  const otherNames = list.filter((l) => l.id !== editing?.id).map((l) => l.name.toLowerCase());
  const createButton = (
    <Button onClick={() => setEditing(null)}>
      <Plus size={16} strokeWidth={1.75} aria-hidden="true" />
      Create label
    </Button>
  );

  return (
    <Layout>
      <SectionHeader
        as="h1"
        title="Labels"
        subtitle="How Shiori sorts your mail. Switch a label off for any mailbox it should skip."
        right={list.length > 0 ? createButton : undefined}
      />

      {labels.isPending && (
        <div role="status" className="space-y-3">
          <span className="sr-only">Loading labels</span>
          <Skeleton className="h-28" />
          <Skeleton className="h-28" />
        </div>
      )}

      {labels.isError && (
        <Notice
          tone="danger"
          title="Could not load your labels"
          action={
            <Button size="sm" variant="secondary" onClick={() => void labels.refetch()}>
              Load labels again
            </Button>
          }
        >
          Check your connection and try again.
        </Notice>
      )}

      {labels.data && list.length === 0 && (
        <EmptyState icon={Tags} title="No labels yet" action={createButton}>
          A label is a name and a few tags, like “invoices” with “receipt” and “due”. Shiori sorts each message into the best fitting one.
        </EmptyState>
      )}

      {list.length > 0 && (
        <ul className="divide-y divide-line overflow-hidden rounded-panel border border-line bg-surface">
          {list.map((label) => (
            <LabelCard
              key={label.id}
              sorted={sorted && (sorted.find((s) => s.category?.toLowerCase() === label.name.toLowerCase())?.count ?? 0)}
              label={label}
              connections={connections.data ?? []}
              colors={colors}
              onEdit={setEditing}
              onDelete={setDeleting}
            />
          ))}
        </ul>
      )}

      <LabelFormDialog open={editing !== undefined} label={editing ?? null} otherNames={otherNames} onClose={() => setEditing(undefined)} />
      <DeleteLabelDialog label={deleting} onClose={() => setDeleting(null)} />
    </Layout>
  );
};

export default Labels;
