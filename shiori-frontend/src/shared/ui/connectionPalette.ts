/**
 * Stable per-connection colour. Eight ink/tint pairs live in index.css as --conn-N-ink / --conn-N-tint
 * (light and dark). The index comes from a hash of the connection id, so a connection keeps its colour
 * on every device. Colour is a scanning aid only: the chip always also shows the provider icon and the address.
 */
export const CONNECTION_PALETTE_SIZE = 8;

export const connectionColorIndex = (connectionId: string): number => {
  let hash = 0x811c9dc5; // FNV-1a
  for (let i = 0; i < connectionId.length; i++) {
    hash ^= connectionId.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0) % CONNECTION_PALETTE_SIZE;
};

export const connectionColorVars = (connectionId: string) => {
  const i = connectionColorIndex(connectionId);
  return { "--chip-ink": `var(--conn-${i}-ink)`, "--chip-tint": `var(--conn-${i}-tint)` } as Record<string, string>;
};
