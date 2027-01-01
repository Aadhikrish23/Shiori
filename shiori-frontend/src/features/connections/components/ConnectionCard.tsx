import { AlertTriangle, CheckCircle2, RefreshCw, Trash2 } from "lucide-react";
import { useContext, useEffect, useState } from "react";
import Button from "../../../shared/ui/components/Button";
import ConnectionChip from "../../../shared/ui/components/ConnectionChip";
import Notice from "../../../shared/ui/components/Notice";
import type { Connection } from "../../../services/connectionService";
import { PluginContext } from "../../../plugin/PluginContext";
import { providerConfig } from "../providers";
import { googleConsentUrl } from "../googleUrl";
import { absoluteTime, relativeTime } from "../format";
import { useReconnect } from "../hooks/useConnections";
import ConnectionSchedule from "./ConnectionSchedule";

interface Props {
  connection: Connection;
  /** Palette slot from the mailbox's position in the account's list. */
  colorIndex: number;
  /** False while there is no Google app to reconnect through. */
  canReconnect: boolean;
  onRemove: (connection: Connection) => void;
  /** The server says this mailbox no longer exists (a schedule call answered 404). */
  onGone: (connection: Connection) => void;
}

/**
 * One mailbox as a small ledger: the chip and its actions on top, then Status, Last processed and Schedule as labelled
 * rows. Status is always words plus an icon.
 */
const ConnectionCard = ({ connection, colorIndex, canReconnect, onRemove, onGone }: Props) => {
  const needsReconnect = connection.status === "needs_reconnect";
  const reconnect = useReconnect();
  // Inside Hina the browser goes to Google with window.location.assign, after a link call that needs no session cookie.
  const link = useContext(PluginContext).connect === "link";
  const [reconnectError, setReconnectError] = useState(false);
  const provider = providerConfig(connection.provider);
  const labelWord = provider?.label ?? connection.provider;

  // Coming back with the browser's Back button can restore this page from the back/forward cache with the button
  // still busy; a restored page is a fresh start.
  const resetReconnect = reconnect.reset;
  useEffect(() => {
    const onShow = (event: PageTransitionEvent) => {
      if (event.persisted) resetReconnect();
    };
    window.addEventListener("pageshow", onShow);
    return () => window.removeEventListener("pageshow", onShow);
  }, [resetReconnect]);

  const startReconnect = () => {
    setReconnectError(false);
    reconnect.mutate(connection.id, {
      onSuccess: (url) => {
        const target = googleConsentUrl(url);
        if (!target) return setReconnectError(true);
        if (link) window.location.assign(target);
        else window.location.href = target;
      },
      onError: () => setReconnectError(true),
    });
  };

  // The button stays "busy" after a successful answer too: the browser is on its way to Google.
  const opening = reconnect.isPending || (reconnect.isSuccess && !reconnectError);

  return (
    // On phones the card reads top to bottom: the mailbox, its facts, then what you can do (Reconnect first, as the next
    // step). From 640 px the actions move up beside the chip.
    <li className="grid gap-3 px-5 py-4 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center sm:gap-x-4">
      <div className="min-w-0 sm:col-start-1 sm:row-start-1">
        <ConnectionChip connection={{ id: connection.id, address: connection.address, provider: connection.provider }} colorIndex={colorIndex} size="md" />
      </div>

      <dl className="grid grid-cols-[6.5rem_minmax(0,1fr)] items-baseline gap-x-3 gap-y-1 text-base sm:col-span-2 sm:row-start-2">
        <dt className="text-sm text-muted">Status</dt>
        <dd className="min-w-0 py-1">
          {needsReconnect ? (
            <>
              <span className="inline-flex items-center gap-1.5 font-medium text-warn">
                <AlertTriangle size={16} strokeWidth={1.75} aria-hidden="true" className="shrink-0" />
                <span className="self-baseline">Needs reconnect</span>
              </span>
              <span className="mt-0.5 block text-sm text-muted">
                {labelWord} rejected the saved sign-in. Reconnect this mailbox to resume processing.
              </span>
            </>
          ) : (
            <span className="inline-flex flex-wrap items-center gap-x-1.5 text-ink">
              <span className="inline-flex items-center gap-1.5 font-medium text-ok">
                <CheckCircle2 size={16} strokeWidth={1.75} aria-hidden="true" className="shrink-0" />
                <span className="self-baseline">Connected</span>
              </span>
              {connection.isRunning && <span className="text-muted">Processing now</span>}
            </span>
          )}
        </dd>

        <dt className="text-sm text-muted">Last processed</dt>
        <dd className="min-w-0 py-1 text-ink">
          {connection.lastProcessedAt ? (
            <time dateTime={connection.lastProcessedAt} title={absoluteTime(connection.lastProcessedAt)}>
              {relativeTime(connection.lastProcessedAt)}
            </time>
          ) : (
            <span className="text-muted">Not processed yet</span>
          )}
        </dd>

        <dt className="text-sm text-muted">Schedule</dt>
        <ConnectionSchedule connection={connection} onGone={() => onGone(connection)} />
      </dl>

      {reconnectError && (
        <Notice tone="danger" title="Could not start the reconnect" className="sm:col-span-2">
          Nothing was changed. Try Reconnect again.
        </Notice>
      )}

      <div className="flex flex-wrap gap-2 [&>*]:flex-1 sm:col-start-2 sm:row-start-1 sm:[&>*]:flex-none">
        {needsReconnect && canReconnect && (
          <Button size="sm" loading={opening} onClick={startReconnect} aria-label={opening ? undefined : `Reconnect ${connection.address}`}>
            {!opening && <RefreshCw size={16} strokeWidth={1.75} aria-hidden="true" />}
            {opening ? "Opening Google" : "Reconnect"}
          </Button>
        )}
        <Button size="sm" variant="danger-quiet" aria-label={`Remove ${connection.address}`} onClick={() => onRemove(connection)}>
          <Trash2 size={16} strokeWidth={1.75} aria-hidden="true" />
          Remove
        </Button>
      </div>
    </li>
  );
};

export default ConnectionCard;
