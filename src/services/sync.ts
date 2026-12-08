import type { AppSettings } from '../domain/settings';
import { syncIssue } from './jiraSync';
import type { SyncOutcome } from './jiraSync';
import { recomputeChangesTaggedWith, recomputeItems } from './recompute';

/** Recomputes everything a projection change may have affected. */
export const applySyncOutcome = async (outcome: SyncOutcome, settings: AppSettings, now: number): Promise<void> => {
  if (outcome.tracedKeysChanged.length > 0) await recomputeChangesTaggedWith(outcome.tracedKeysChanged, settings, now);
  if (outcome.affectedTargets.length > 0) await recomputeItems(outcome.affectedTargets, settings, now);
};

/** Reads one work item from Jira again and recomputes what depends on it. */
export const refreshIssue = async (issueKey: string, settings: AppSettings, now: number): Promise<void> => {
  await applySyncOutcome(await syncIssue(issueKey, settings, now), settings, now);
};
