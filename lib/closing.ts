export type PositionStatus = "open" | "closed_pending_sync" | "closed";

export type CloseEvidence = { kind: string; liquidity: bigint; blockTime: number };

export type StatusRow = { nftMint: string; status: PositionStatus; closedAt: number | null };

/**
 * When the ledger itself says the position ended: its close event, or the removal that emptied it.
 * Events must be in chain order. Null means the history that explains the ending is not saved.
 */
export function closeTimeOf(events: CloseEvidence[]): number | null {
  let liquidity = 0n;
  let openKnown = false;
  let emptiedAt: number | null = null;
  for (const event of events) {
    if (event.kind === "close") return event.blockTime;
    if (event.kind === "open" || event.kind === "add") {
      if (event.kind === "open") openKnown = true;
      liquidity += event.liquidity;
      emptiedAt = null;
    } else if (event.kind === "remove") {
      liquidity -= event.liquidity;
      if (openKnown && liquidity <= 0n) emptiedAt = event.blockTime;
    }
  }
  return emptiedAt;
}

/** A missing NFT is not proof of a close: only saved events are. Returns the rows that must change. */
export function settleMissing(rows: StatusRow[], held: string[], events: Map<string, CloseEvidence[]>): StatusRow[] {
  const heldMints = new Set(held);
  const changes: StatusRow[] = [];
  for (const row of rows) {
    if (heldMints.has(row.nftMint)) continue;
    const closedAt = closeTimeOf(events.get(row.nftMint) ?? []);
    const status: PositionStatus = closedAt == null ? "closed_pending_sync" : "closed";
    if (row.status !== status || row.closedAt !== closedAt) changes.push({ nftMint: row.nftMint, status, closedAt });
  }
  return changes;
}

export function readStatus(value: unknown): PositionStatus {
  return value === "closed" || value === "closed_pending_sync" ? value : "open";
}

export function statusLabel(status: PositionStatus) {
  return status === "open" ? "Open" : status === "closed" ? "Closed" : "Pending sync";
}
