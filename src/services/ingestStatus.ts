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
  /** Repository the event named; null when it named none. Missing on outcomes recorded before 9 Dec 2026. */
  repo?: string | null;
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

/** The repository of an outcome. Outcomes recorded before repositories were stored name it in the text. */
export const outcomeRepo = (outcome: IngestOutcome): string | null =>
  outcome.repo ?? / from ([A-Za-z0-9][A-Za-z0-9._/-]*?)[,.]/.exec(outcome.detail)?.[1] ?? null;

/** Forgets outcomes of a repository whose data was removed: they describe data that no longer exists. */
export const clearOutcomesFor = async (repo: string): Promise<void> => {
  const current = await loadIngestStatus();
  const next: IngestStatus = {
    lastAccepted: current.lastAccepted && outcomeRepo(current.lastAccepted) === repo ? null : current.lastAccepted,
    lastRejected: current.lastRejected && outcomeRepo(current.lastRejected) === repo ? null : current.lastRejected,
  };
  await kvs.set(STATUS_KEY, next);
};

/** An administrator has dealt with the last rejected request. */
export const dismissRejected = async (): Promise<void> => {
  const current = await loadIngestStatus();
  await kvs.set(STATUS_KEY, { ...current, lastRejected: null });
};
