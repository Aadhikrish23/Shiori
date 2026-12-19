import { Mail } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import Button from "../../../shared/ui/components/Button";
import EmptyState from "../../../shared/ui/components/EmptyState";
import Notice from "../../../shared/ui/components/Notice";
import Skeleton from "../../../shared/ui/components/Skeleton";
import type { Connection } from "../../../services/connectionService";
import { apiStatus } from "../apiError";
import { connectMessage } from "../connectErrors";
import AddMailboxButton from "../components/AddMailboxButton";
import ConnectionCard from "../components/ConnectionCard";
import RemoveConnectionDialog from "../components/RemoveConnectionDialog";
import { useConnectionColors, useConnections, useRemoveConnection } from "../hooks/useConnections";

type Flash =
  | { kind: "connected"; id: string }
  | { kind: "error"; code: string }
  | { kind: "removed"; address: string }
  | { kind: "gone" };

/** The one-time messages: what Google's return trip said, and what was just removed. */
const flashContent = (flash: Flash, connections: Connection[] | undefined) => {
  if (flash.kind === "error") {
    const m = connectMessage(flash.code);
    return { tone: "danger" as const, title: m.title, body: m.next };
  }
  if (flash.kind === "removed") {
    return {
      tone: "ok" as const,
      title: `Removed ${flash.address}`,
      body: "Its stored emails, labels and results are deleted, and Shiori's access at Google is revoked.",
    };
  }
  if (flash.kind === "gone") {
    return {
      tone: "warn" as const,
      title: "That mailbox is no longer connected",
      body: "It was removed somewhere else. The list now shows what is left.",
    };
  }
  const connected = connections?.find((c) => c.id === flash.id);
  return {
    tone: "ok" as const,
    title: connected ? `${connected.address} is connected` : "Mailbox connected",
    body: "Run processing from Emails, or set a schedule below.",
  };
};

const ConnectionsPanel = () => {
  const { data, isPending, isError, refetch } = useConnections();
  const colors = useConnectionColors();
  const removal = useRemoveConnection();

  const [params, setParams] = useSearchParams();
  // Google's return trip lands here as ?connected=<id> or ?error=<code>. Read it once, show it once, then take it out of
  // the address so a refresh or a shared link does not repeat it.
  const [flash, setFlash] = useState<Flash | null>(() => {
    const error = params.get("error");
    if (error) return { kind: "error", code: error };
    const id = params.get("connected");
    return id ? { kind: "connected", id } : null;
  });
  useEffect(() => {
    if (!params.has("connected") && !params.has("error")) return;
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        next.delete("connected");
        next.delete("error");
        return next;
      },
      { replace: true },
    );
  }, [params, setParams]);

  const [target, setTarget] = useState<Connection | null>(null);
  const [removeError, setRemoveError] = useState<string | null>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const focusHeadingOnClose = useRef(false);

  // After a removal the button that opened the dialog is gone: put focus on the section heading instead.
  useEffect(() => {
    if (!target && focusHeadingOnClose.current) {
      focusHeadingOnClose.current = false;
      headingRef.current?.focus();
    }
  }, [target]);

  const confirmRemove = () => {
    if (!target) return;
    const { id, address } = target;
    setRemoveError(null);
    removal.mutate(id, {
      onSuccess: () => {
        focusHeadingOnClose.current = true;
        setFlash({ kind: "removed", address });
        setTarget(null);
      },
      onError: (err) => {
        if (apiStatus(err) === 404) {
          // Already gone (removed elsewhere): the list is the truth, so refresh it and say so.
          focusHeadingOnClose.current = true;
          void refetch();
          setFlash({ kind: "gone" });
          setTarget(null);
          return;
        }
        setRemoveError(
          apiStatus(err) === 0
            ? "Shiori could not be reached. Nothing was deleted. Check your connection and try again."
            : "Nothing was deleted. Try again.",
        );
      },
    });
  };

  const cancelRemove = () => {
    setTarget(null);
    setRemoveError(null);
  };

  const content = flash ? flashContent(flash, data) : null;
  // A connected notice names the address, so it waits for the list instead of flashing a nameless version.
  const showFlash = content && !(flash?.kind === "connected" && isPending);
  const hasConnections = !!data && data.length > 0;

  return (
    <section aria-labelledby="connections-heading">
      <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
        <div className="min-w-0">
          <h2 id="connections-heading" ref={headingRef} tabIndex={-1} className="text-lg outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent">
            Connections
          </h2>
          <p className="mt-0.5 text-sm text-muted">The mailboxes Shiori reads and sorts. Every message shows which one it came from.</p>
        </div>
        {hasConnections && <AddMailboxButton variant="secondary" />}
      </div>

      {showFlash && content && (
        <Notice
          tone={content.tone}
          title={content.title}
          className="mb-4"
          action={
            <Button size="sm" variant="ghost" onClick={() => setFlash(null)}>
              Dismiss
            </Button>
          }
        >
          {content.body}
        </Notice>
      )}

      {isPending && (
        <div role="status" className="space-y-3">
          <span className="sr-only">Loading mailboxes</span>
          <Skeleton className="h-40" />
          <Skeleton className="h-40" />
        </div>
      )}

      {isError && (
        <Notice
          tone="danger"
          title="Could not load your mailboxes"
          action={
            <Button size="sm" variant="secondary" onClick={() => void refetch()}>
              Load mailboxes again
            </Button>
          }
        >
          Check your connection and try again.
        </Notice>
      )}

      {data && data.length === 0 && (
        <EmptyState
          icon={Mail}
          title="Connect your first mailbox"
          action={<AddMailboxButton size="md" />}
        >
          Shiori reads and sorts the mail in a Gmail mailbox once you connect it. You can add more later, and every message will say which mailbox it came from.
        </EmptyState>
      )}

      {hasConnections && (
        <ul className="divide-y divide-line overflow-hidden rounded-panel border border-line bg-surface">
          {data.map((connection) => (
            <ConnectionCard
              key={connection.id}
              connection={connection}
              colorIndex={colors[connection.id] ?? 0}
              onRemove={(c) => {
                setRemoveError(null);
                setTarget(c);
              }}
              onGone={() => {
                void refetch();
                setFlash({ kind: "gone" });
              }}
            />
          ))}
        </ul>
      )}

      <RemoveConnectionDialog
        connection={target}
        busy={removal.isPending}
        error={removeError}
        onCancel={cancelRemove}
        onConfirm={confirmRemove}
      />
    </section>
  );
};

export default ConnectionsPanel;
