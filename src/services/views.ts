import type { AppSettings } from '../domain/settings';
import { changeId, compareIssueKeys } from '../engine/evaluate';
import type { EvidenceRef, Finding, RuleId, Verification } from '../engine/types';
import type { CommitView, FindingView, ItemView, PanelView, ReadinessView, RunView } from '../shared/api';
import { getLatestReverifyRequests, getOpenChangeFindings } from '../storage/findings';
import { countTargetsByProject, getItemsByKeys, getTargetsByProject, getTargetsForTestCases } from '../storage/items';
import { getChangeSummaries, loadChanges } from '../storage/ledger';
import { evaluateTargets, isTarget } from './recompute';
import type { EvaluatedTarget } from './recompute';

/**
 * Read models for the screens. They run the engine on the current ledger, so a
 * screen always shows what the engine would decide right now.
 */

export const RULE_NAMES: Record<RuleId, string> = {
  R1_STALE_VERIFICATION: 'Code changed after test',
  R2_REQUIREMENT_DRIFT: 'Text changed after test',
  R3_UNVERIFIED_RISK_CONTROL: 'Risk control not verified',
  R4_MISSING_VERIFICATION: 'Verification missing',
  R5_UNTRACED_CHANGE: 'Untraced change',
  R6_FAILED_VERIFICATION: 'Test failed',
};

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

const commitEvidence = (finding: Finding): Array<Extract<EvidenceRef, { type: 'commit' }>> =>
  finding.evidence.filter((entry): entry is Extract<EvidenceRef, { type: 'commit' }> => entry.type === 'commit');

export const buildItemViews = async (evaluated: readonly EvaluatedTarget[]): Promise<ItemView[]> => {
  const testCaseKeys = unique(evaluated.flatMap((entry) => entry.evaluation.testCases.map((pair) => pair.testCaseKey)));
  const changeIds = unique(
    evaluated.flatMap((entry) => entry.evaluation.findings.flatMap((finding) => commitEvidence(finding).map((c) => c.changeId))),
  );
  const [testCases, summaries] = await Promise.all([getItemsByKeys(testCaseKeys), getChangeSummaries(changeIds)]);

  const toFindingView = (entry: EvaluatedTarget, finding: Finding): FindingView => {
    const waiver = finding.waiverId === null ? undefined : entry.waivers.find((w) => w.id === finding.waiverId);
    const runEvidence = finding.evidence.find(
      (e): e is Extract<EvidenceRef, { type: 'verification' }> => e.type === 'verification',
    );
    return {
      ruleId: finding.ruleId,
      ruleName: RULE_NAMES[finding.ruleId],
      severity: finding.severity,
      blocking: finding.blocking,
      waiver: waiver ? { rationale: waiver.rationale, acceptedBy: waiver.acceptedBy, acceptedAt: waiver.acceptedAt } : null,
      explanation: finding.explanation,
      testCaseKey: finding.testCaseKey,
      commits: commitEvidence(finding).map(
        (commit): CommitView => ({
          repo: commit.repo,
          commitSha: commit.commitSha,
          subject: summaries.get(commit.changeId)?.subject ?? '',
          author: commit.author,
          committedAt: commit.committedAt,
          paths: commit.paths,
          totalPaths: commit.totalPaths,
        }),
      ),
      run: runEvidence
        ? {
            testCaseKey: runEvidence.testCaseKey,
            result: runEvidence.result,
            repo: runEvidence.repo,
            commitSha: runEvidence.commitSha,
            executedAt: runEvidence.executedAt,
            runId: runEvidence.runId,
            source: runEvidence.source,
          }
        : null,
    };
  };

  return evaluated
    .map(
      (entry): ItemView => ({
        key: entry.item.issueKey,
        summary: entry.item.summary,
        role: entry.item.kind === 'RC' ? 'RC' : 'REQ',
        safetyClass: entry.safetyClass,
        status: entry.evaluation.status,
        reason: entry.evaluation.reason,
        blocking: entry.evaluation.blocking,
        findings: entry.evaluation.findings.map((finding) => toFindingView(entry, finding)),
        testCases: entry.evaluation.testCases.map((pair) => ({
          key: pair.testCaseKey,
          summary: testCases.get(pair.testCaseKey)?.summary ?? '',
          state: pair.state,
          latest: pair.latest ? toRunView(pair.latest) : null,
        })),
      }),
    )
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
  const [targets, totalItems, openChangeFindings] = await Promise.all([
    getTargetsByProject(projectKey, READINESS_ITEM_LIMIT),
    countTargetsByProject(projectKey),
    getOpenChangeFindings(UNTRACED_LIMIT),
  ]);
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
    truncated: totalItems > targets.length,
    totalItems,
    untracedCommits,
  };
};
