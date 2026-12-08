/** Types shared by resolvers and the frontend. No runtime code. */

export interface IngestOutcomeView {
  at: number;
  type: string;
  detail: string;
}

export interface LedgerCounts {
  requirements: number;
  riskControls: number;
  testCases: number;
  changeRequests: number;
  commits: number;
  testRuns: number;
  openFindings: number;
  blockingFindings: number;
}

export interface IngestionView {
  /** False while the app database is still being prepared after installation or upgrade. */
  schemaReady: boolean;
  webTriggerUrl: string;
  token: { hint: string; createdAt: number; createdBy: string } | null;
  lastAccepted: IngestOutcomeView | null;
  lastRejected: IngestOutcomeView | null;
  counts: LedgerCounts | null;
}

export interface CreatedToken {
  /** Shown once. The app keeps only a hash. */
  token: string;
  hint: string;
}

/** Resolver results are wrapped so the frontend can show a specific message instead of a generic failure. */
export type ResolverResult<T> = { ok: true; data: T } | { ok: false; code: 'forbidden' | 'error'; message: string };
