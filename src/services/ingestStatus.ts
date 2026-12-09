import { kvs } from '@forge/kvs';

/**
 * Last outcome of ingestion, for the settings page. The web trigger can only
 * answer with fixed responses, so this is where an administrator sees why a
 * request was rejected. Only authenticated requests are recorded.
 */

const STATUS_KEY = 'ingest-status';

export interface IngestStats {
  received: number;
  stored: number;
  unmatched: number;
  untraced: number;
  verified: number;
  stale: number;
  unverified: number;
}

export interface IngestOutcome {
  at: number;
  type: string;
  detail: string;
  /** Numbers of an accepted event, so the settings page can show them as counters. */
  stats?: IngestStats;
  /** Repository of an accepted event. */
  repo?: string;
}

export interface IngestStatus {
  lastAccepted: IngestOutcome | null;
  lastRejected: IngestOutcome | null;
}

const isOutcome = (value: unknown): value is IngestOutcome =>
  typeof value === 'object' &&
  value !== null &&
  typeof (value as IngestOutcome).at === 'number' &&
  typeof (value as IngestOutcome).type === 'string' &&
  typeof (value as IngestOutcome).detail === 'string';

export const loadIngestStatus = async (): Promise<IngestStatus> => {
  const stored = await kvs.get<Partial<IngestStatus>>(STATUS_KEY);
  return {
    lastAccepted: isOutcome(stored?.lastAccepted) ? stored.lastAccepted : null,
    lastRejected: isOutcome(stored?.lastRejected) ? stored.lastRejected : null,
  };
};

const record = async (field: keyof IngestStatus, outcome: IngestOutcome): Promise<void> => {
  const current = await loadIngestStatus();
  await kvs.set(STATUS_KEY, { ...current, [field]: { ...outcome, detail: outcome.detail.slice(0, 500) } });
};

export const recordAccepted = (outcome: IngestOutcome): Promise<void> => record('lastAccepted', outcome);

export const recordRejected = (outcome: IngestOutcome): Promise<void> => record('lastRejected', outcome);

/** Forgets the last accepted event when it came from a repository whose data was removed. */
export const clearAcceptedFor = async (repo: string): Promise<void> => {
  const current = await loadIngestStatus();
  if (current.lastAccepted?.repo !== repo) return;
  await kvs.set(STATUS_KEY, { ...current, lastAccepted: null });
};
