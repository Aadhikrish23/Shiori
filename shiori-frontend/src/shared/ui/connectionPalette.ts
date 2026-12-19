/**
 * Per-connection colour. Eight ink/tint pairs live in index.css as --conn-N-ink / --conn-N-tint (light and dark).
 *
 * Where the account's connections are known, the colour is the connection's position in the list sorted by creation
 * (`connectionColorIndexes`), so up to eight mailboxes always look different. Where the order is not known, the index
 * falls back to a hash of the connection id, which is stable on every device but can collide. Removing a mailbox
 * shifts the colours of the ones created after it. Colour is a scanning aid only: the chip always also shows the
 * provider icon and the address.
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

/** Colour index by position: ids in creation order (as GET /connections lists them) get 0, 1, 2 ... wrapping after eight. */
export const connectionColorIndexes = (idsInCreationOrder: readonly string[]): Record<string, number> =>
  Object.fromEntries(idsInCreationOrder.map((id, position) => [id, position % CONNECTION_PALETTE_SIZE]));

/** CSS variables for a chip. Pass the positional `index` when known; otherwise the id's hash picks the colour. */
export const connectionColorVars = (connectionId: string, index?: number) => {
  const i = index === undefined ? connectionColorIndex(connectionId) : ((index % CONNECTION_PALETTE_SIZE) + CONNECTION_PALETTE_SIZE) % CONNECTION_PALETTE_SIZE;
  return { "--chip-ink": `var(--conn-${i}-ink)`, "--chip-tint": `var(--conn-${i}-tint)` } as Record<string, string>;
};
