import type { EvidenceRef, Finding, ItemEvaluation, RuleId, Waiver } from '../engine/types';
import type { CommitView, FindingView, ItemView, RunView } from './api';

/**
 * Presentation rules shared by the screens and the export: how engine findings
 * are grouped and worded. Pure functions, no Forge imports.
 *
 * The engine reports staleness per test case, so one commit that touches a
 * risk control verified by two test cases gives two findings. People think in
 * causes, not in pairs, so findings with the same cause are shown once, with
 * the test cases they affect.
 */

export const RULE_NAMES: Record<RuleId, string> = {
  R1_STALE_VERIFICATION: 'Code changed after test',
  R2_REQUIREMENT_DRIFT: 'Text changed after test',
  R3_UNVERIFIED_RISK_CONTROL: 'Risk control not verified',
  R4_MISSING_VERIFICATION: 'Verification missing',
  R5_UNTRACED_CHANGE: 'Untraced change',
  R6_FAILED_VERIFICATION: 'Test failed',
};

export const shortSha = (commitSha: string): string => commitSha.slice(0, 7);

/** "A", "A and B", "A, B and C". */
export const joinKeys = (keys: readonly string[]): string => {
  if (keys.length <= 1) return keys.join('');
  return `${keys.slice(0, -1).join(', ')} and ${keys[keys.length - 1]}`;
};

/** Sorts LAB-2 before LAB-10. */
const byIssueKey = (a: string, b: string): number => {
  const [aProject = '', aNumber = ''] = a.split(/-(?=\d+$)/);
  const [bProject = '', bNumber = ''] = b.split(/-(?=\d+$)/);
  if (aProject !== bProject) return aProject < bProject ? -1 : 1;
  return Number(aNumber) - Number(bNumber) || (a < b ? -1 : a > b ? 1 : 0);
};

const unique = <T>(values: Iterable<T>): T[] => [...new Set(values)];

type CommitEvidence = Extract<EvidenceRef, { type: 'commit' }>;
type RunEvidence = Extract<EvidenceRef, { type: 'verification' }>;

const commitsOf = (finding: Finding): CommitEvidence[] =>
  finding.evidence.filter((entry): entry is CommitEvidence => entry.type === 'commit');

const runOf = (finding: Finding): RunEvidence | undefined =>
  finding.evidence.find((entry): entry is RunEvidence => entry.type === 'verification');

/** Findings with the same key have the same cause and are shown as one. */
const groupKey = (finding: Finding): string => {
  switch (finding.ruleId) {
    case 'R1_STALE_VERIFICATION':
      return `R1|${commitsOf(finding)
        .map((commit) => commit.changeId)
        .sort()
        .join(',')}`;
    case 'R6_FAILED_VERIFICATION':
      return `R6|${runOf(finding)?.commitSha ?? ''}`;
    default:
      return finding.ruleId;
  }
};

const testWord = (count: number): string => (count === 1 ? 'test' : 'tests');
const hasHave = (count: number): string => (count === 1 ? 'has' : 'have');
const isAre = (count: number): string => (count === 1 ? 'is' : 'are');

interface GroupContext {
  /** "requirement" or "risk control". */
  noun: string;
  evaluation: ItemEvaluation;
}

const explain = (ruleId: RuleId, findings: readonly Finding[], commits: readonly CommitView[], testCaseKeys: readonly string[], context: GroupContext): string => {
  const { noun, evaluation } = context;
  switch (ruleId) {
    case 'R1_STALE_VERIFICATION': {
      const who = commits.length === 1 ? `Commit ${shortSha((commits[0] as CommitView).commitSha)}` : `${commits.length} commits`;
      return `${who} changed code covered by this ${noun} after its ${testWord(testCaseKeys.length)} passed.`;
    }
    case 'R2_REQUIREMENT_DRIFT':
      return `The text of this ${noun} changed after its ${testWord(testCaseKeys.length)} passed.`;
    case 'R6_FAILED_VERIFICATION': {
      const run = findings.map(runOf).find((entry) => entry !== undefined);
      const subject = testCaseKeys.length === 1 ? 'The test' : 'The tests';
      return run ? `${subject} failed on commit ${shortSha(run.commitSha)}.` : `${subject} failed.`;
    }
    case 'R4_MISSING_VERIFICATION': {
      const missing = evaluation.testCases.filter((pair) => pair.state === 'NO_RUN').map((pair) => pair.testCaseKey);
      if (evaluation.testCases.length === 0) return `No test case is linked to this ${noun}.`;
      return `${joinKeys(missing)} ${hasHave(missing.length)} no recorded run.`;
    }
    case 'R3_UNVERIFIED_RISK_CONTROL': {
      if (evaluation.testCases.length === 0) return `No test case is linked to this ${noun}.`;
      const keysIn = (state: string): string[] =>
        evaluation.testCases.filter((pair) => pair.state === state).map((pair) => pair.testCaseKey);
      const parts: string[] = [];
      const stale = keysIn('STALE');
      const failed = keysIn('FAILED');
      const noRun = keysIn('NO_RUN');
      if (stale.length > 0) parts.push(`${joinKeys(stale)} ${isAre(stale.length)} stale`);
      if (failed.length > 0) parts.push(`${joinKeys(failed)} failed`);
      if (noRun.length > 0) parts.push(`${joinKeys(noRun)} ${hasHave(noRun.length)} no recorded run`);
      return `No valid test evidence: ${parts.join('; ')}.`;
    }
    case 'R5_UNTRACED_CHANGE':
      return findings[0]?.explanation ?? '';
  }
};

const toCommitView = (commit: CommitEvidence, subjects: ReadonlyMap<string, string>): CommitView => ({
  repo: commit.repo,
  commitSha: commit.commitSha,
  subject: subjects.get(commit.changeId) ?? '',
  author: commit.author,
  committedAt: commit.committedAt,
  paths: commit.paths,
  totalPaths: commit.totalPaths,
});

const toRunView = (run: RunEvidence): RunView => ({
  testCaseKey: run.testCaseKey,
  result: run.result,
  repo: run.repo,
  commitSha: run.commitSha,
  executedAt: run.executedAt,
  runId: run.runId,
  source: run.source,
});

/**
 * Groups the findings of one work item by cause. Groups keep the engine's
 * priority order. A group is blocking when any of its findings blocks, and
 * accepted only when all of them are accepted.
 */
export const groupFindings = (
  evaluation: ItemEvaluation,
  role: 'REQ' | 'RC',
  waivers: readonly Waiver[],
  subjects: ReadonlyMap<string, string>,
): FindingView[] => {
  const groups = new Map<string, Finding[]>();
  for (const finding of evaluation.findings) {
    const key = groupKey(finding);
    const list = groups.get(key);
    if (list) list.push(finding);
    else groups.set(key, [finding]);
  }
  const context: GroupContext = { noun: role === 'RC' ? 'risk control' : 'requirement', evaluation };

  const views = [...groups.values()].map((findings): FindingView => {
    const first = findings[0] as Finding;
    const commits = new Map<string, CommitView>();
    for (const finding of findings) {
      for (const commit of commitsOf(finding)) {
        if (!commits.has(commit.changeId)) commits.set(commit.changeId, toCommitView(commit, subjects));
      }
    }
    const commitList = [...commits.values()].sort((a, b) => a.committedAt - b.committedAt);
    // R3 and R4 name their test cases in the sentence, so they carry no separate list.
    const namesTests = first.ruleId === 'R3_UNVERIFIED_RISK_CONTROL' || first.ruleId === 'R4_MISSING_VERIFICATION';
    const testCaseKeys = namesTests
      ? []
      : unique(findings.map((finding) => finding.testCaseKey).filter((key): key is string => key !== null)).sort(byIssueKey);
    const allWaived = findings.every((finding) => finding.waived);
    const waiver = allWaived ? waivers.find((entry) => entry.id === first.waiverId) : undefined;
    const run = findings.map(runOf).find((entry) => entry !== undefined);

    return {
      ruleId: first.ruleId,
      ruleName: RULE_NAMES[first.ruleId],
      severity: findings.some((finding) => finding.severity === 'blocker') ? 'blocker' : 'warning',
      blocking: findings.some((finding) => finding.blocking),
      waiver: waiver ? { rationale: waiver.rationale, acceptedBy: waiver.acceptedBy, acceptedAt: waiver.acceptedAt } : null,
      explanation: explain(first.ruleId, findings, commitList, testCaseKeys, context),
      testCaseKeys,
      note: null,
      commits: commitList,
      run: run ? toRunView(run) : null,
    };
  });
  return foldRiskControlFinding(views, evaluation);
};

export const NO_OTHER_EVIDENCE = 'No other valid evidence for this risk control.';

/**
 * "Risk control not verified" (R3) often only restates the cause shown above
 * it: the tests are stale because of a code or text change already on screen.
 * In that case it becomes one line on the first such card instead of a card of
 * its own. Blocking and acceptance of the card then cover both findings, as
 * accepting and requesting re-verification always act on all of them.
 */
const foldRiskControlFinding = (views: FindingView[], evaluation: ItemEvaluation): FindingView[] => {
  const riskControl = views.find((view) => view.ruleId === 'R3_UNVERIFIED_RISK_CONTROL');
  if (!riskControl) return views;
  const notValid = evaluation.testCases.filter((pair) => pair.state !== 'VALID');
  const causes = views.filter((view) => view.ruleId === 'R1_STALE_VERIFICATION' || view.ruleId === 'R2_REQUIREMENT_DRIFT');
  const explained = new Set(causes.flatMap((view) => view.testCaseKeys));
  const onlyStaleAndShown =
    notValid.length > 0 && notValid.every((pair) => pair.state === 'STALE' && explained.has(pair.testCaseKey));
  const target = causes[0];
  if (!onlyStaleAndShown || !target) return views;

  const merged: FindingView = {
    ...target,
    note: NO_OTHER_EVIDENCE,
    severity: target.severity === 'blocker' || riskControl.severity === 'blocker' ? 'blocker' : 'warning',
    blocking: target.blocking || riskControl.blocking,
    waiver: target.waiver !== null && riskControl.waiver !== null ? target.waiver : null,
  };
  return views.filter((view) => view !== riskControl).map((view) => (view === target ? merged : view));
};

/** A few words for tables and banners, for example "Code changed after test: commit bb55463". */
export const findingHeadline = (finding: FindingView): string => {
  switch (finding.ruleId) {
    case 'R1_STALE_VERIFICATION': {
      const latest = finding.commits[finding.commits.length - 1];
      if (finding.commits.length === 1 && latest) return `Code changed after test: commit ${shortSha(latest.commitSha)}`;
      return `Code changed after test: ${finding.commits.length} commits`;
    }
    case 'R6_FAILED_VERIFICATION':
      return finding.testCaseKeys.length > 0 ? `Test failed: ${joinKeys(finding.testCaseKeys)}` : 'Test failed';
    case 'R4_MISSING_VERIFICATION':
      return finding.explanation.replace(/\.$/, '');
    default:
      return finding.ruleName;
  }
};

/** The short reason of a work item: "Current" when verified, otherwise the most important cause. */
export const itemHeadline = (status: ItemView['status'], findings: readonly FindingView[]): string => {
  if (status === 'VERIFIED' && findings.every((finding) => finding.waiver !== null)) return 'Current';
  const first = findings.find((finding) => finding.waiver === null) ?? findings[0];
  return first ? findingHeadline(first) : 'Current';
};

// ---------------------------------------------------------------------------
// Release readiness banner
// ---------------------------------------------------------------------------

export type BlockerLine =
  | { kind: 'commit'; commit: CommitView; itemKeys: string[] }
  | { kind: 'item'; itemKey: string; text: string };

const SUBJECT_LIMIT = 50;

export const clip = (text: string, limit: number = SUBJECT_LIMIT): string =>
  text.length <= limit ? text : `${text.slice(0, limit - 1).trimEnd()}…`;

/** "Commit bb55463 (LAB-30 Speed up glucose unit…) changed code covered by LAB-2 and LAB-11." */
export const describeCommitLine = (line: Extract<BlockerLine, { kind: 'commit' }>): string => {
  const subject = line.commit.subject === '' ? '' : ` (${clip(line.commit.subject)})`;
  return `Commit ${shortSha(line.commit.commitSha)}${subject} changed code covered by ${joinKeys(line.itemKeys)}.`;
};

/**
 * What blocks a release, by cause: one line per commit that made work items
 * stale, then one line per work item blocked for another reason. A risk
 * control that is "not verified" only because of such a commit gets no
 * separate line.
 */
export const groupBlockers = (items: readonly ItemView[]): BlockerLine[] => {
  const byCommit = new Map<string, { commit: CommitView; itemKeys: string[] }>();
  const itemLines: BlockerLine[] = [];

  for (const item of items) {
    if (!item.blocking) continue;
    const blocking = item.findings.filter((finding) => finding.blocking);
    const codeChanges = blocking.filter((finding) => finding.ruleId === 'R1_STALE_VERIFICATION');
    for (const finding of codeChanges) {
      for (const commit of finding.commits) {
        const key = `${commit.repo}@${commit.commitSha}`;
        const entry = byCommit.get(key) ?? { commit, itemKeys: [] };
        if (!entry.itemKeys.includes(item.key)) entry.itemKeys.push(item.key);
        byCommit.set(key, entry);
      }
    }
    const others = blocking.filter(
      (finding) =>
        finding.ruleId !== 'R1_STALE_VERIFICATION' &&
        !(finding.ruleId === 'R3_UNVERIFIED_RISK_CONTROL' && blocking.length > 1),
    );
    const firstOther = others[0];
    if (firstOther) itemLines.push({ kind: 'item', itemKey: item.key, text: findingHeadline(firstOther) });
  }

  const commitLines: BlockerLine[] = [...byCommit.values()]
    .sort((a, b) => b.commit.committedAt - a.commit.committedAt)
    .map((entry) => ({ kind: 'commit', commit: entry.commit, itemKeys: [...entry.itemKeys].sort(byIssueKey) }));
  return [...commitLines, ...itemLines];
};
