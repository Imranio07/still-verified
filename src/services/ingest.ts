import type { IngestEvent, TestResultEvent } from '../ingest/events';
import { getItemsByKeys, getTargetsForTestCases } from '../storage/items';
import { insertChanges, insertVerifications, loadChanges } from '../storage/ledger';
import type { VerificationInsert } from '../storage/ledger';
import { findItemsAffectedByChanges, recomputeChanges, recomputeItems } from './recompute';
import type { RecomputeSummary } from './recompute';
import { queueGraphSync } from './graphSync';
import { loadSettings } from './settingsStore';

/**
 * Applies one validated event to the ledger and recomputes what it affects.
 * The web trigger and the demo simulator both call this function, so demo
 * events take the same path as events from a real CI system.
 */

export interface IngestSummary {
  type: IngestEvent['type'];
  repo: string;
  /** Commits or test case results in the event. */
  received: number;
  /** Of those, how many were new to the ledger (commits) or matched a known test case (results). */
  stored: number;
  /** Test results whose key is not a known test case. Always 0 for commits. */
  unmatched: number;
  /** Commits in the event that reference no requirement, risk control or change request (rule R5). */
  untraced: number;
  recompute: RecomputeSummary;
}

const ingestTestResult = async (event: TestResultEvent, now: number): Promise<IngestSummary> => {
  const settings = await loadSettings();
  const resultKeys = event.results.map((result) => result.testCaseKey);
  const known = await getItemsByKeys(resultKeys);
  const testCaseResults = event.results.filter((result) => known.get(result.testCaseKey)?.kind === 'TC');

  const targetsByTestCase = await getTargetsForTestCases(testCaseResults.map((result) => result.testCaseKey));
  const targetKeys = [...new Set([...targetsByTestCase.values()].flat())];
  const targets = await getItemsByKeys(targetKeys);

  const rows: VerificationInsert[] = [];
  const affected = new Set<string>();
  for (const result of testCaseResults) {
    const base = {
      testCaseKey: result.testCaseKey,
      repo: event.repo,
      commitSha: event.commitSha,
      result: result.result,
      executedAt: event.executedAt,
      seq: now * 1000,
      runId: event.runId,
      source: event.source,
    };
    const linked = (targetsByTestCase.get(result.testCaseKey) ?? []).filter((key) => {
      const kind = targets.get(key)?.kind;
      return kind === 'REQ' || kind === 'RC';
    });
    if (linked.length === 0) {
      // Kept in the ledger so the run is not lost, but it verifies nothing yet.
      rows.push({ ...base, targetKey: '', targetFingerprint: null });
      continue;
    }
    for (const targetKey of linked) {
      // The fingerprint records which version of the text this run verified.
      rows.push({ ...base, targetKey, targetFingerprint: targets.get(targetKey)?.fingerprint ?? null });
      affected.add(targetKey);
    }
  }

  await insertVerifications(rows);
  const recompute = await recomputeItems([...affected], settings, now);
  return {
    type: event.type,
    repo: event.repo,
    received: event.results.length,
    stored: testCaseResults.length,
    unmatched: event.results.length - testCaseResults.length,
    untraced: 0,
    recompute,
  };
};

export const ingestEvent = async (event: IngestEvent, now: number): Promise<IngestSummary> => {
  const summary = await applyEvent(event, now);
  // The graph is a copy for Atlassian search and agents; the ledger above is the source of truth.
  await queueGraphSync(event);
  return summary;
};

const applyEvent = async (event: IngestEvent, now: number): Promise<IngestSummary> => {
  if (event.type === 'test-result') return ingestTestResult(event, now);

  const settings = await loadSettings();
  const stored = await insertChanges(event, now);
  // Recompute for every commit in the event, not only new ones: a repeated
  // delivery then repairs a recomputation that failed half way the first time.
  const changes = await loadChanges(stored.changeIds);
  const affected = await findItemsAffectedByChanges(changes);
  const recompute = await recomputeItems(affected, settings, now);
  const traceCheck = await recomputeChanges(stored.changeIds, settings, now);
  return {
    type: event.type,
    repo: event.repo,
    received: event.commits.length,
    stored: stored.newChangeIds.length,
    unmatched: 0,
    untraced: traceCheck.untraced,
    recompute,
  };
};

const plural = (count: number, singular: string, pluralForm = `${singular}s`): string =>
  `${count} ${count === 1 ? singular : pluralForm}`;

export const describeSummary = (summary: IngestSummary): string => {
  const { statuses } = summary.recompute;
  const evaluated =
    `${plural(summary.recompute.evaluated, 'work item')} re-evaluated: ` +
    `${statuses.VERIFIED} verified, ${statuses.STALE} stale, ${statuses.UNVERIFIED} unverified.`;
  if (summary.type === 'code-change') {
    const untraced =
      summary.untraced > 0
        ? ` ${plural(summary.untraced, 'commit references', 'commits reference')} no requirement, risk control or change request.`
        : '';
    return `${plural(summary.received, 'commit')} from ${summary.repo}, ${summary.stored} new. ${evaluated}${untraced}`;
  }
  const unmatched = summary.unmatched > 0 ? `, ${summary.unmatched} did not` : '';
  return (
    `${plural(summary.received, 'test result')} from ${summary.repo}, ` +
    `${summary.stored} matched a test case${unmatched}. ${evaluated}`
  );
};

export const summaryStats = (summary: IngestSummary) => ({
  received: summary.received,
  stored: summary.stored,
  unmatched: summary.unmatched,
  untraced: summary.untraced,
  verified: summary.recompute.statuses.VERIFIED,
  stale: summary.recompute.statuses.STALE,
  unverified: summary.recompute.statuses.UNVERIFIED,
});
