import { AlertTriangle, Mail } from "lucide-react";
import { cn } from "../cn";
import { connectionColorVars } from "../connectionPalette";
import { providerIcons, providerLabel } from "../providerIcons";

export interface ChipConnection {
  id: string;
  address: string;
  provider: string;
  status?: "active" | "needs_reconnect";
}

interface Props {
  connection: ChipConnection;
  /** Icon and first letter only, for tight rows. The address stays in the accessible name and the tooltip. */
  compact?: boolean;
  /**
   * Palette slot 0-7 from the connection's position in its account's list (see `connectionColorIndexes`).
   * Leave it out where the order is unknown and the colour falls back to a hash of the id.
   */
  colorIndex?: number;
  /** "md" is for the one chip that heads a row or card; messages in a list use the default "sm". */
  size?: "sm" | "md";
  className?: string;
}

/**
 * Identifies which mailbox (or workspace) something belongs to: provider icon + address, with a colour
 * from a fixed palette (by list position when `colorIndex` is given, else by a hash of the id). Colour never carries
 * meaning alone.
 */
const ConnectionChip = ({ connection, compact = false, colorIndex, size = "sm", className }: Props) => {
  const Icon = providerIcons[connection.provider] ?? Mail;
  const needsReconnect = connection.status === "needs_reconnect";
  const name = `${connection.address}, ${providerLabel(connection.provider)}${needsReconnect ? ", needs reconnect" : ""}`;

  return (
    <span
      title={name}
      role={compact ? "img" : undefined}
      aria-label={compact ? name : undefined}
      style={connectionColorVars(connection.id, colorIndex)}
      className={cn(
        "inline-flex max-w-full items-center gap-1.5 rounded-control border font-medium",
        size === "md" ? "h-7 px-2.5 text-sm" : "h-6 px-2 text-xs",
        "border-[color-mix(in_srgb,var(--chip-ink)_40%,transparent)] bg-[var(--chip-tint)] text-[var(--chip-ink)]",
        className,
      )}
    >
      <Icon size={size === "md" ? 16 : 14} strokeWidth={1.75} aria-hidden="true" className="shrink-0" />
      {compact ? (
        <span aria-hidden="true" className="font-semibold uppercase">
          {connection.address.charAt(0)}
        </span>
      ) : (
        <span className="truncate">{connection.address}</span>
      )}
      {needsReconnect && (
        <>
          <AlertTriangle size={size === "md" ? 16 : 14} strokeWidth={1.75} aria-hidden="true" className="shrink-0" />
          {!compact && <span className="shrink-0">Needs reconnect</span>}
        </>
      )}
    </span>
  );
};

export default ConnectionChip;
