import { resolveSafetyClass } from '../domain/settings';
import type { AppSettings } from '../domain/settings';
import { changeId, evaluateChange, evaluateItem } from '../engine/evaluate';
import { inferScopePaths, normalizePath, pathMatchesPattern } from '../engine/scope';
import type {
  CodeChange,
  ItemEvaluation,
  SafetyClass,
  ScopeRule,
  TraceKind,
  Verification,
  VerificationStatus,
  Waiver,
} from '../engine/types';
import { getActiveWaivers, resolveAllFindings, syncFindings } from '../storage/findings';
import {
  getAllIncludeRules,
  getItemsByKeys,
  getScopeRules,
  getTestCasesForTargets,
  setPropertyState,
  updateEvaluation,
} from '../storage/items';
import type { TraceItemRecord } from '../storage/items';
import {
  getChangeIdsTaggedWith,
  getChangeIdsTouching,
  getIssueKeysTaggedOnPaths,
  getLatestRuns,
  literalPrefix,
  loadChanges,
} from '../storage/ledger';
import { propertyState, writeStatusProperty } from './issueProperty';

/**
 * Evaluation and recomputation. `evaluateTargets` loads the part of the ledger
 * that matters for the given work items and runs the pure engine. Screens call
 * it to show exactly what the engine sees; `recomputeItems` also stores the
 * result. Every event path (CI ingestion, Jira events, demo simulation) ends here.
 */

export interface EvaluatedTarget {
  item: TraceItemRecord;
  safetyClass: SafetyClass;
  evaluation: ItemEvaluation;
  waivers: Waiver[];
  /** Paths inferred from commits that reference the item, per repository. */
  inferredScope: Array<{ repo: string; path: string }>;
  scopeRules: ScopeRule[];
}

export interface RecomputeSummary {
  evaluated: number;
  statuses: Record<VerificationStatus, number>;
  blockingItems: number;
  findingsOpened: number;
  findingsResolved: number;
}

const emptySummary = (): RecomputeSummary => ({
  evaluated: 0,
  statuses: { VERIFIED: 0, STALE: 0, UNVERIFIED: 0 },
  blockingItems: 0,
  findingsOpened: 0,
  findingsResolved: 0,
});

/** Log lines are limited per invocation, so only the first items are logged one by one. */
const ITEM_LOG_LIMIT = 25;

export const isTarget = (item: TraceItemRecord): boolean => item.kind === 'REQ' || item.kind === 'RC';

const unique = <T>(values: Iterable<T>): T[] => [...new Set(values)];

export const evaluateTargets = async (
  targets: readonly TraceItemRecord[],
  settings: AppSettings,
): Promise<EvaluatedTarget[]> => {
  if (targets.length === 0) return [];
  const targetKeys = targets.map((item) => item.issueKey);

  const [testCasesByTarget, scopeRules, waivers, latestRuns, taggedIds] = await Promise.all([
    getTestCasesForTargets(targetKeys),
    getScopeRules(targetKeys),
    getActiveWaivers(targetKeys),
    getLatestRuns(targetKeys),
    getChangeIdsTaggedWith(targetKeys),
  ]);

  // Runs of test cases that are no longer linked are not evidence for the item.
  const runsByTarget = new Map<string, Verification[]>();
  for (const run of latestRuns) {
    if (!(testCasesByTarget.get(run.targetKey) ?? []).includes(run.testCaseKey)) continue;
    const list = runsByTarget.get(run.targetKey);
    if (list) list.push(run);
    else runsByTarget.set(run.targetKey, [run]);
  }

  // First load: commits that reference an item (they define its scope) and the
  // commits the latest runs were executed on (they define "after the run").
  const baseIds = new Set<string>();
  for (const ids of taggedIds.values()) for (const id of ids) baseIds.add(id);
  for (const run of latestRuns) baseIds.add(changeId(run.repo, run.commitSha));
  const changesById = new Map<string, CodeChange>();
  for (const change of await loadChanges([...baseIds])) changesById.set(change.id, change);

  // Second load: later commits that may touch each item's scope.
  const inferredByTarget = new Map<string, Map<string, Set<string>>>();
  const candidateIdsByTarget = new Map<string, string[]>();
  for (const item of targets) {
    const tagged = (taggedIds.get(item.issueKey) ?? [])
      .map((id) => changesById.get(id))
      .filter((change): change is CodeChange => change !== undefined);
    const inferred = inferScopePaths(item.issueKey, tagged);
    inferredByTarget.set(item.issueKey, inferred);

    const passedRuns = (runsByTarget.get(item.issueKey) ?? []).filter((run) => run.result === 'passed');
    if (passedRuns.length === 0) continue;
    const earliestAnchor = Math.min(
      ...passedRuns.map((run) => changesById.get(changeId(run.repo, run.commitSha))?.committedAt ?? run.executedAt),
    );
    const exactPaths = unique([...inferred.values()].flatMap((paths) => [...paths]));
    const prefixes = (scopeRules.get(item.issueKey) ?? [])
      .filter((rule) => rule.mode === 'include')
      .map((rule) => literalPrefix(normalizePath(rule.pattern)));
    if (exactPaths.length === 0 && prefixes.length === 0) continue;
    candidateIdsByTarget.set(item.issueKey, await getChangeIdsTouching(exactPaths, prefixes, earliestAnchor));
  }
  const missingIds = unique([...candidateIdsByTarget.values()].flat()).filter((id) => !changesById.has(id));
  for (const change of await loadChanges(missingIds)) changesById.set(change.id, change);

  return targets.map((item) => {
    const key = item.issueKey;
    const runs = runsByTarget.get(key) ?? [];
    const changeIds = unique([
      ...(taggedIds.get(key) ?? []),
      ...runs.map((run) => changeId(run.repo, run.commitSha)),
      ...(candidateIdsByTarget.get(key) ?? []),
    ]);
    const safetyClass = resolveSafetyClass(settings, item.projectKey, item.safetyClassOverride);
    const itemWaivers = waivers.get(key) ?? [];
    const itemRules = scopeRules.get(key) ?? [];

    const evaluation = evaluateItem({
      item: {
        key,
        kind: item.kind as TraceKind,
        safetyClass,
        fingerprint: item.fingerprint,
        testCaseKeys: testCasesByTarget.get(key) ?? [],
        manualScope: itemRules,
      },
      verifications: runs,
      changes: changeIds.map((id) => changesById.get(id)).filter((change): change is CodeChange => change !== undefined),
      waivers: itemWaivers,
      severityTable: settings.severityTable,
    });

    const inferredScope: Array<{ repo: string; path: string }> = [];
    for (const [repo, paths] of inferredByTarget.get(key) ?? []) {
      for (const path of [...paths].sort()) inferredScope.push({ repo, path });
    }
    return { item, safetyClass, evaluation, waivers: itemWaivers, inferredScope, scopeRules: itemRules };
  });
};

export const recomputeItems = async (
  keys: readonly string[],
  settings: AppSettings,
  now: number,
): Promise<RecomputeSummary> => {
  const summary = emptySummary();
  const targets = [...(await getItemsByKeys(unique(keys))).values()].filter(isTarget);

  for (const { item, safetyClass, evaluation } of await evaluateTargets(targets, settings)) {
    const key = item.issueKey;
    const sync = await syncFindings(key, evaluation.findings, safetyClass, now);
    await updateEvaluation(key, evaluation.status, evaluation.reason, evaluation.blocking, now);
    // Keep the work item property in step, writing only when it changes.
    const state = propertyState(evaluation.status, evaluation.blocking);
    if (item.propertyState !== state && (await writeStatusProperty(item.issueId, evaluation.status, evaluation.blocking))) {
      await setPropertyState(key, state);
    }

    summary.evaluated += 1;
    summary.statuses[evaluation.status] += 1;
    if (evaluation.blocking) summary.blockingItems += 1;
    summary.findingsOpened += sync.opened;
    summary.findingsResolved += sync.resolved;
    if (summary.evaluated <= ITEM_LOG_LIMIT) {
      const rules = evaluation.findings.map((finding) => finding.ruleId.slice(0, 2)).join(',') || 'none';
      console.log(`recompute ${key}: ${evaluation.status} class=${safetyClass} blocking=${evaluation.blocking} rules=${rules}`);
    }
  }
  return summary;
};

/** R5 for the given commits: opens or resolves "untraced change" findings. */
export const recomputeChanges = async (
  changeIds: readonly string[],
  settings: AppSettings,
  now: number,
): Promise<{ evaluated: number; untraced: number }> => {
  const changes = await loadChanges(unique(changeIds));
  if (changes.length === 0) return { evaluated: 0, untraced: 0 };

  const referenced = await getItemsByKeys(unique(changes.flatMap((change) => change.issueKeys)));
  // A commit is traced when it references a requirement, risk control or change request.
  const tracedKeys = new Set([...referenced.values()].filter((item) => item.kind !== 'TC').map((item) => item.issueKey));
  const waivers = await getActiveWaivers(changes.map((change) => change.id));

  let untraced = 0;
  for (const change of changes) {
    const finding = evaluateChange({
      change,
      tracedKeys,
      safetyClass: settings.defaultSafetyClass,
      waivers: waivers.get(change.id) ?? [],
      severityTable: settings.severityTable,
    });
    if (finding) untraced += 1;
    await syncFindings(change.id, finding ? [finding] : [], settings.defaultSafetyClass, now);
  }
  return { evaluated: changes.length, untraced };
};

/** Re-checks R5 for every commit that references one of these work items. */
export const recomputeChangesTaggedWith = async (
  issueKeys: readonly string[],
  settings: AppSettings,
  now: number,
): Promise<void> => {
  const tagged = await getChangeIdsTaggedWith(unique(issueKeys));
  const ids = unique([...tagged.values()].flat());
  if (ids.length > 0) await recomputeChanges(ids, settings, now);
};

/**
 * Work items whose evaluation may change because of these commits: items the
 * commits reference, items whose inferred scope contains a changed path, and
 * items with a manual include rule that matches a changed path.
 */
export const findItemsAffectedByChanges = async (changes: readonly CodeChange[]): Promise<string[]> => {
  const keys = new Set<string>();
  for (const change of changes) for (const key of change.issueKeys) keys.add(key);

  const paths = unique(changes.flatMap((change) => change.paths));
  for (const key of await getIssueKeysTaggedOnPaths(paths)) keys.add(key);

  for (const { itemKey, rule } of await getAllIncludeRules()) {
    if (keys.has(itemKey)) continue;
    const matches = changes.some(
      (change) =>
        (rule.repo === null || rule.repo === change.repo) && change.paths.some((path) => pathMatchesPattern(rule.pattern, path)),
    );
    if (matches) keys.add(itemKey);
  }
  return [...keys];
};

/** Closes the findings of a work item that is no longer tracked. */
export const closeFindingsFor = (issueKey: string, now: number): Promise<void> => resolveAllFindings(issueKey, now);
