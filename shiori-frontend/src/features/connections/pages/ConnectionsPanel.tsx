import { Mail } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import Button from "../../../shared/ui/components/Button";
import EmptyState from "../../../shared/ui/components/EmptyState";
import DismissButton from "../../../shared/ui/components/DismissButton";
import Notice from "../../../shared/ui/components/Notice";
import Skeleton from "../../../shared/ui/components/Skeleton";
import type { Connection } from "../../../services/connectionService";
import { apiStatus } from "../apiError";
import { connectMessage } from "../connectErrors";
import AddMailboxButton from "../components/AddMailboxButton";
import ConnectionCard from "../components/ConnectionCard";
import RemoveConnectionDialog from "../components/RemoveConnectionDialog";
import { useUrlParams } from "../../email/hooks/useUrlParams";
import GoogleSetup from "../components/GoogleSetup";
import { useConnectionColors, useConnections, useGoogleSetup, useRemoveConnection } from "../hooks/useConnections";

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
      title: `${flash.address} was removed`,
      body: "Its stored emails and results are deleted from Shiori. Your labels stay.",
    };
  }
  if (flash.kind === "gone") {
    return {
      tone: "warn" as const,
      title: "That mailbox is no longer connected",
      body: "It was removed somewhere else. The list now shows what is left.",
    };
  }
  // ?connected=<id> is only believed when the id is one of this account's mailboxes: a made-up or stale id says nothing.
  const connected = connections?.find((c) => c.id === flash.id);
  if (!connected) return null;
  return {
    tone: "ok" as const,
    title: `${connected.address} is connected`,
    body: "Run processing from Emails, or set a schedule below.",
  };
};

const ConnectionsPanel = () => {
  const { data, isPending, isError, refetch } = useConnections();
  const colors = useConnectionColors();
  const removal = useRemoveConnection();

  const { params, change } = useUrlParams();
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
    change(
      (next) => {
        next.delete("connected");
        next.delete("error");
      },
      { replace: true },
    );
  }, [params, change]);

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

  const removing = useRef(false);
  const [busy, setBusy] = useState(false);

  const confirmRemove = async () => {
    if (!target || removing.current) return; // a second click while the first is in flight sends nothing
    removing.current = true;
    setBusy(true);
    setRemoveError(null);
    const { id, address } = target;
    const close = (next: Flash) => {
      focusHeadingOnClose.current = true;
      setFlash(next);
      setTarget(null);
    };
    try {
      await removal.mutateAsync(id);
      close({ kind: "removed", address });
    } catch (err) {
      if (apiStatus(err) === 404) {
        // Already gone (removed elsewhere): the list is the truth, so refresh it and say so.
        void refetch();
        close({ kind: "gone" });
        return;
      }
      // The answer was lost or an error: the mailbox may be gone anyway. Ask the server before saying anything.
      const latest = await refetch();
      if (latest.data && !latest.data.some((c) => c.id === id)) close({ kind: "removed", address });
      else setRemoveError("We could not confirm the removal. Reload to check, then try again.");
    } finally {
      removing.current = false;
      setBusy(false);
    }
  };

  const cancelRemove = () => {
    setTarget(null);
    setRemoveError(null);
  };

  const content = flash ? flashContent(flash, data) : null;
  // A connected notice names the address, so it waits for the list instead of flashing a nameless version.
  const showFlash = !!content;
  const hasConnections = !!data && data.length > 0;
  const googleSetup = useGoogleSetup();
  const googleMissing = googleSetup?.configured === false;

  return (
    <section aria-labelledby="connections-heading" className="flex flex-col">
      <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
        <div className="min-w-0">
          <h2 id="connections-heading" ref={headingRef} tabIndex={-1} className="text-lg outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent">
            Connections
          </h2>
        </div>
        {hasConnections && !googleMissing && <AddMailboxButton variant="secondary" />}
      </div>

      {showFlash && content && (
        <Notice
          tone={content.tone}
          title={content.title}
          className="mb-4"
          action={<DismissButton onClick={() => setFlash(null)} />}
        >
          {content.body}
        </Notice>
      )}

      {/* Until there is a Google app its steps come first; afterwards it is a footnote under the mailboxes. One element
          either way, so what it just said ("Saved") survives the move. */}
      {googleSetup && (
        <div className={googleMissing ? undefined : "order-last mt-4"}>
          <GoogleSetup status={googleSetup} />
        </div>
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
          action={googleMissing ? undefined : <AddMailboxButton size="md" />}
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
              canReconnect={!googleMissing}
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
        busy={busy}
        error={removeError}
        onCancel={cancelRemove}
        onConfirm={() => void confirmRemove()}
      />
    </section>
  );
};

export default ConnectionsPanel;
