import type { AppSettings } from '../domain/settings';
import { changeId, compareIssueKeys } from '../engine/evaluate';
import type { EvidenceRef, Finding, Verification } from '../engine/types';
import type { ItemView, PanelView, ReadinessView, RunView } from '../shared/api';
import { groupFindings, itemHeadline } from '../shared/present';
import { getLatestReverifyRequests, getOpenChangeFindings } from '../storage/findings';
import { countTargetsByProject, getItemsByKeys, getTargetsByProject, getTargetsForTestCases } from '../storage/items';
import { getChangeSummaries, loadChanges } from '../storage/ledger';
import { evaluateTargets, isTarget } from './recompute';
import type { EvaluatedTarget } from './recompute';
import { visibleOnly } from './access';

/**
 * Read models for the screens. They run the engine on the current ledger, so a
 * screen always shows what the engine would decide right now.
 */

const READINESS_ITEM_LIMIT = 100;
const UNTRACED_LIMIT = 20;
const SCOPE_PATH_LIMIT = 30;

const unique = <T>(values: Iterable<T>): T[] => [...new Set(values)];

const toRunView = (run: Verification): RunView => ({
  testCaseKey: run.testCaseKey,
  result: run.result,
  repo: run.repo,
  commitSha: run.commitSha,
  executedAt: run.executedAt,
  runId: run.runId,
  source: run.source,
});

const commitIds = (finding: Finding): string[] =>
  finding.evidence.flatMap((entry: EvidenceRef) => (entry.type === 'commit' ? [entry.changeId] : []));

export const buildItemViews = async (evaluated: readonly EvaluatedTarget[]): Promise<ItemView[]> => {
  const testCaseKeys = unique(evaluated.flatMap((entry) => entry.evaluation.testCases.map((pair) => pair.testCaseKey)));
  const changeIds = unique(evaluated.flatMap((entry) => entry.evaluation.findings.flatMap(commitIds)));
  const [testCases, summaries] = await Promise.all([getItemsByKeys(testCaseKeys), getChangeSummaries(changeIds)]);
  const subjects = new Map([...summaries].map(([id, summary]) => [id, summary.subject]));

  return evaluated
    .map((entry): ItemView => {
      const role = entry.item.kind === 'RC' ? 'RC' : 'REQ';
      const findings = groupFindings(entry.evaluation, role, entry.waivers, subjects);
      return {
        key: entry.item.issueKey,
        summary: entry.item.summary,
        role,
        safetyClass: entry.safetyClass,
        status: entry.evaluation.status,
        reason: entry.evaluation.reason,
        headline: itemHeadline(entry.evaluation.status, findings),
        blocking: entry.evaluation.blocking,
        findings,
        testCases: entry.evaluation.testCases.map((pair) => ({
          key: pair.testCaseKey,
          summary: testCases.get(pair.testCaseKey)?.summary ?? '',
          state: pair.state,
          latest: pair.latest ? toRunView(pair.latest) : null,
        })),
      };
    })
    .sort((a, b) => compareIssueKeys(a.key, b.key));
};

export const buildPanelView = async (issueKey: string, settings: AppSettings, canAct: boolean): Promise<PanelView> => {
  const item = (await getItemsByKeys([issueKey])).get(issueKey);
  if (!item) return { state: 'untracked' };

  if (!isTarget(item)) {
    if (item.kind === 'CR') return { state: 'supporting', role: 'CR', verifies: [] };
    const targetKeys = (await getTargetsForTestCases([issueKey])).get(issueKey) ?? [];
    const targets = await getItemsByKeys(targetKeys);
    return {
      state: 'supporting',
      role: 'TC',
      verifies: [...targets.values()]
        .filter(isTarget)
        .map((target) => ({ key: target.issueKey, summary: target.summary, status: target.status }))
        .sort((a, b) => compareIssueKeys(a.key, b.key)),
    };
  }

  const evaluated = await evaluateTargets([item], settings);
  const [view] = await buildItemViews(evaluated);
  const entry = evaluated[0];
  if (!view || !entry) return { state: 'untracked' };
  const request = (await getLatestReverifyRequests([issueKey])).get(issueKey);

  return {
    state: 'tracked',
    item: view,
    scope: {
      inferred: entry.inferredScope.slice(0, SCOPE_PATH_LIMIT),
      inferredTotal: entry.inferredScope.length,
      rules: entry.scopeRules,
    },
    reverification: request
      ? { issueKey: request.issueKey, requestedBy: request.requestedBy, requestedAt: request.requestedAt }
      : null,
    canAct,
  };
};

export const buildReadinessView = async (projectKey: string, settings: AppSettings): Promise<ReadinessView> => {
  const [allTargets, totalItems, openChangeFindings] = await Promise.all([
    getTargetsByProject(projectKey, READINESS_ITEM_LIMIT),
    countTargetsByProject(projectKey),
    getOpenChangeFindings(UNTRACED_LIMIT),
  ]);
  // Issue security levels can hide single work items inside a project the user can browse.
  const targets = await visibleOnly(allTargets);
  const hidden = allTargets.length - targets.length;
  if (hidden > 0) console.log(`readiness: ${hidden} work items of ${projectKey} hidden from this user`);
  const items = await buildItemViews(await evaluateTargets(targets, settings));

  // Untraced commits cannot be assigned to a project, so they are shown for the whole site.
  const changes = await loadChanges(openChangeFindings.map((finding) => finding.changeId));
  const summaries = await getChangeSummaries(changes.map((change) => change.id));
  const byId = new Map(changes.map((change) => [change.id, change]));
  const untracedCommits: ReadinessView['untracedCommits'] = [];
  for (const finding of openChangeFindings) {
    const change = byId.get(finding.changeId);
    if (!change) continue;
    untracedCommits.push({
      repo: change.repo,
      commitSha: change.commitSha,
      subject: summaries.get(changeId(change.repo, change.commitSha))?.subject ?? '',
      author: change.author,
      committedAt: change.committedAt,
      paths: change.paths.slice(0, 5),
      totalPaths: change.paths.length,
      explanation: finding.explanation,
    });
  }

  return {
    schemaReady: true,
    projectKey,
    items,
    truncated: totalItems > allTargets.length,
    totalItems: totalItems - hidden,
    untracedCommits,
  };
};
