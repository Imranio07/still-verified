import { stableKey } from './hash';
import { compareOrder, isAfter } from './order';
import type { Ordered } from './order';
import { buildScope, pathsInScope } from './scope';
import type { TraceScope } from './scope';
import { resolveSeverity } from './severity';
import type {
  ChangeInput,
  CodeChange,
  EvidenceRef,
  Finding,
  ItemEvaluation,
  ItemInput,
  PairEvaluation,
  RuleId,
  SafetyClass,
  SeverityTable,
  Verification,
  VerificationStatus,
  Waiver,
} from './types';

/**
 * Rule engine v1. Deterministic: the same ledger always gives the same
 * findings, and no language model is involved.
 *
 * A requirement or risk control is evaluated per linked test case. It is
 * VERIFIED only when every linked test case has a latest run that passed and
 * nothing relevant changed after it.
 */

const EVIDENCE_PATH_LIMIT = 20;
const EXPLANATION_PATH_LIMIT = 3;

/** Order in which findings are listed and in which the status reason is picked. */
const RULE_PRIORITY: readonly RuleId[] = [
  'R6_FAILED_VERIFICATION',
  'R4_MISSING_VERIFICATION',
  'R1_STALE_VERIFICATION',
  'R2_REQUIREMENT_DRIFT',
  'R3_UNVERIFIED_RISK_CONTROL',
  'R5_UNTRACED_CHANGE',
];

export const changeId = (repo: string, commitSha: string): string => `${repo}@${commitSha.toLowerCase()}`;

export const shortSha = (commitSha: string): string => commitSha.slice(0, 7);

/** Sorts LAB-2 before LAB-10. */
export const compareIssueKeys = (a: string, b: string): number => {
  const [aProject = '', aNumber = ''] = a.split(/-(?=\d+$)/);
  const [bProject = '', bNumber = ''] = b.split(/-(?=\d+$)/);
  if (aProject !== bProject) return aProject < bProject ? -1 : 1;
  const diff = Number(aNumber) - Number(bNumber);
  if (Number.isFinite(diff) && diff !== 0) return diff;
  return a < b ? -1 : a > b ? 1 : 0;
};

const changeOrder = (change: CodeChange): Ordered => ({ at: change.committedAt, seq: change.seq });
const runOrder = (run: Verification): Ordered => ({ at: run.executedAt, seq: run.seq });

interface TriggeringChange {
  change: CodeChange;
  /** Changed paths that belong to the trace scope. */
  paths: string[];
}

interface PairDetail extends PairEvaluation {
  triggering: TriggeringChange[];
  drift: boolean;
}

type FindingDraft = Omit<Finding, 'severity' | 'waived' | 'waiverId' | 'blocking'>;

/** The latest run that passed or failed. A skipped run proves nothing either way. */
const latestDecisiveRun = (runs: readonly Verification[]): Verification | null => {
  let latest: Verification | null = null;
  for (const run of runs) {
    if (run.result === 'skipped') continue;
    if (latest === null) {
      latest = run;
      continue;
    }
    const order = compareOrder(runOrder(run), runOrder(latest));
    // A full tie cannot be ordered by time, so the id keeps the result deterministic.
    if (order > 0 || (order === 0 && run.id > latest.id)) latest = run;
  }
  return latest;
};

const evaluatePair = (
  itemKey: string,
  itemFingerprint: string | null,
  testCaseKey: string,
  verifications: readonly Verification[],
  changes: readonly CodeChange[],
  changesById: ReadonlyMap<string, CodeChange>,
  scope: TraceScope,
): PairDetail => {
  const runs = verifications.filter((run) => run.targetKey === itemKey && run.testCaseKey === testCaseKey);
  const latest = latestDecisiveRun(runs);
  if (latest === null) return { testCaseKey, state: 'NO_RUN', latest: null, triggering: [], drift: false };
  if (latest.result === 'failed') return { testCaseKey, state: 'FAILED', latest, triggering: [], drift: false };

  // "After the run" means after the commit the run was executed on. When that
  // commit is unknown, the time of the run itself is the best available anchor.
  const verifiedId = changeId(latest.repo, latest.commitSha);
  const verifiedCommit = changesById.get(verifiedId);
  const anchor = verifiedCommit ? changeOrder(verifiedCommit) : runOrder(latest);

  const triggering: TriggeringChange[] = [];
  for (const change of changes) {
    if (change.id === verifiedId) continue;
    if (!isAfter(changeOrder(change), anchor)) continue;
    const paths = pathsInScope(scope, change.repo, change.paths);
    if (paths.length > 0) triggering.push({ change, paths });
  }
  triggering.sort((a, b) => compareOrder(changeOrder(a.change), changeOrder(b.change)) || (a.change.id < b.change.id ? -1 : 1));

  const drift =
    itemFingerprint !== null && latest.targetFingerprint !== null && itemFingerprint !== latest.targetFingerprint;

  return { testCaseKey, state: triggering.length > 0 || drift ? 'STALE' : 'VALID', latest, triggering, drift };
};

const commitEvidence = (change: CodeChange, relevantPaths: readonly string[]): EvidenceRef => ({
  type: 'commit',
  changeId: change.id,
  repo: change.repo,
  commitSha: change.commitSha,
  committedAt: change.committedAt,
  author: change.author,
  paths: relevantPaths.slice(0, EVIDENCE_PATH_LIMIT),
  totalPaths: relevantPaths.length,
});

const runEvidence = (run: Verification): EvidenceRef => ({
  type: 'verification',
  verificationId: run.id,
  testCaseKey: run.testCaseKey,
  repo: run.repo,
  commitSha: run.commitSha,
  result: run.result,
  executedAt: run.executedAt,
  runId: run.runId,
  source: run.source,
});

const describePaths = (paths: readonly string[]): string => {
  if (paths.length <= EXPLANATION_PATH_LIMIT) return paths.join(', ');
  return `${paths.slice(0, EXPLANATION_PATH_LIMIT).join(', ')} and ${paths.length - EXPLANATION_PATH_LIMIT} more`;
};

const joinKeys = (keys: readonly string[]): string => {
  if (keys.length <= 1) return keys.join('');
  return `${keys.slice(0, -1).join(', ')} and ${keys[keys.length - 1]}`;
};

const staleFinding = (itemKey: string, pair: PairDetail, run: Verification): FindingDraft => {
  const last = pair.triggering[pair.triggering.length - 1] as TriggeringChange;
  const count = pair.triggering.length;
  const what =
    count === 1
      ? `commit ${shortSha(last.change.commitSha)} (${describePaths(last.paths)})`
      : `${count} commits, latest ${shortSha(last.change.commitSha)} (${describePaths(last.paths)}),`;
  return {
    ruleId: 'R1_STALE_VERIFICATION',
    subjectType: 'item',
    subjectKey: itemKey,
    testCaseKey: pair.testCaseKey,
    causeKey: stableKey(['R1', itemKey, pair.testCaseKey, run.id, ...pair.triggering.map((t) => t.change.id)]),
    explanation: `Code changed by ${what} after ${pair.testCaseKey} passed on commit ${shortSha(run.commitSha)}.`,
    evidence: [...pair.triggering.map((t) => commitEvidence(t.change, t.paths)), runEvidence(run)],
  };
};

const driftFinding = (itemKey: string, fingerprint: string | null, pair: PairDetail, run: Verification): FindingDraft => ({
  ruleId: 'R2_REQUIREMENT_DRIFT',
  subjectType: 'item',
  subjectKey: itemKey,
  testCaseKey: pair.testCaseKey,
  causeKey: stableKey(['R2', itemKey, pair.testCaseKey, run.id, fingerprint ?? '']),
  explanation:
    `The text of ${itemKey} changed after ${pair.testCaseKey} passed on commit ${shortSha(run.commitSha)}. ` +
    'The run verified an earlier version of the text.',
  evidence: [{ type: 'fingerprint', verified: run.targetFingerprint, current: fingerprint }, runEvidence(run)],
});

const failedFinding = (itemKey: string, pair: PairDetail, run: Verification): FindingDraft => ({
  ruleId: 'R6_FAILED_VERIFICATION',
  subjectType: 'item',
  subjectKey: itemKey,
  testCaseKey: pair.testCaseKey,
  causeKey: stableKey(['R6', itemKey, pair.testCaseKey, run.id]),
  explanation: `${pair.testCaseKey} failed on commit ${shortSha(run.commitSha)} (run ${run.runId}).`,
  evidence: [runEvidence(run)],
});

const missingFinding = (itemKey: string, pairs: readonly PairDetail[]): FindingDraft | null => {
  if (pairs.length === 0) {
    return {
      ruleId: 'R4_MISSING_VERIFICATION',
      subjectType: 'item',
      subjectKey: itemKey,
      testCaseKey: null,
      causeKey: stableKey(['R4', itemKey, 'no-test-case']),
      explanation: `No test case is linked to ${itemKey}.`,
      evidence: [],
    };
  }
  const neverRun = pairs.filter((pair) => pair.state === 'NO_RUN').map((pair) => pair.testCaseKey);
  if (neverRun.length === 0) return null;
  let explanation: string;
  if (neverRun.length === pairs.length) {
    explanation =
      pairs.length === 1
        ? `${neverRun[0]} is linked to ${itemKey} but has no recorded run.`
        : `None of the ${pairs.length} test cases linked to ${itemKey} has a recorded run.`;
  } else {
    explanation =
      `${joinKeys(neverRun)} ${neverRun.length === 1 ? 'has' : 'have'} no recorded run ` +
      `(${neverRun.length} of ${pairs.length} test cases linked to ${itemKey}).`;
  }
  return {
    ruleId: 'R4_MISSING_VERIFICATION',
    subjectType: 'item',
    subjectKey: itemKey,
    testCaseKey: neverRun.length === 1 ? (neverRun[0] as string) : null,
    causeKey: stableKey(['R4', itemKey, 'no-run', ...neverRun]),
    explanation,
    evidence: neverRun.map((testCaseKey) => ({ type: 'testCase', testCaseKey })),
  };
};

/** What exactly makes a pair not valid. Part of the R3 cause, so a waiver ends when it changes. */
const pairCause = (pair: PairDetail, fingerprint: string | null): string => {
  switch (pair.state) {
    case 'VALID':
      return `${pair.testCaseKey}:VALID`;
    case 'NO_RUN':
      return `${pair.testCaseKey}:NO_RUN`;
    case 'FAILED':
      return `${pair.testCaseKey}:FAILED:${pair.latest?.id ?? ''}`;
    case 'STALE':
      return [
        `${pair.testCaseKey}:STALE:${pair.latest?.id ?? ''}`,
        ...pair.triggering.map((t) => t.change.id),
        pair.drift ? `drift:${fingerprint ?? ''}` : '',
      ].join(',');
  }
};

const unverifiedRiskControlFinding = (
  itemKey: string,
  fingerprint: string | null,
  pairs: readonly PairDetail[],
): FindingDraft | null => {
  const notValid = pairs.filter((pair) => pair.state !== 'VALID');
  if (pairs.length > 0 && notValid.length === 0) return null;

  const details =
    pairs.length === 0
      ? 'no test case is linked'
      : notValid
          .map((pair) => {
            if (pair.state === 'FAILED') return `${pair.testCaseKey} failed`;
            if (pair.state === 'NO_RUN') return `${pair.testCaseKey} has no recorded run`;
            return `${pair.testCaseKey} is stale`;
          })
          .join('; ');

  const evidence: EvidenceRef[] = [];
  for (const pair of notValid) {
    evidence.push(pair.latest ? runEvidence(pair.latest) : { type: 'testCase', testCaseKey: pair.testCaseKey });
  }

  return {
    ruleId: 'R3_UNVERIFIED_RISK_CONTROL',
    subjectType: 'item',
    subjectKey: itemKey,
    testCaseKey: null,
    causeKey: stableKey(['R3', itemKey, ...pairs.map((pair) => pairCause(pair, fingerprint))]),
    explanation: `Risk control ${itemKey} has no valid verification: ${details}.`,
    evidence,
  };
};

const findWaiver = (draft: FindingDraft, waivers: readonly Waiver[]): Waiver | null => {
  let match: Waiver | null = null;
  for (const waiver of waivers) {
    if (waiver.ruleId !== draft.ruleId || waiver.subjectKey !== draft.subjectKey || waiver.causeKey !== draft.causeKey) {
      continue;
    }
    if (match === null || waiver.acceptedAt < match.acceptedAt || (waiver.acceptedAt === match.acceptedAt && waiver.id < match.id)) {
      match = waiver;
    }
  }
  return match;
};

const finalize = (
  draft: FindingDraft,
  safetyClass: SafetyClass,
  severityTable: SeverityTable,
  waivers: readonly Waiver[],
): Finding => {
  const severity = resolveSeverity(severityTable, safetyClass, draft.ruleId);
  const waiver = findWaiver(draft, waivers);
  return {
    ...draft,
    severity,
    waived: waiver !== null,
    waiverId: waiver?.id ?? null,
    // A waiver lifts the block but the finding stays visible.
    blocking: severity === 'blocker' && waiver === null,
  };
};

const compareFindings = (a: Finding, b: Finding): number => {
  const byRule = RULE_PRIORITY.indexOf(a.ruleId) - RULE_PRIORITY.indexOf(b.ruleId);
  if (byRule !== 0) return byRule;
  return compareIssueKeys(a.testCaseKey ?? '', b.testCaseKey ?? '');
};

const verifiedReason = (pairs: readonly PairDetail[]): string => {
  const only = pairs.length === 1 ? pairs[0] : undefined;
  if (only?.latest) {
    return `${only.testCaseKey} passed on commit ${shortSha(only.latest.commitSha)} and no relevant change was recorded after it.`;
  }
  const subject = pairs.length === 2 ? 'Both linked test cases' : `All ${pairs.length} linked test cases`;
  return `${subject} passed and no relevant change was recorded after them.`;
};

export const evaluateItem = (input: ItemInput): ItemEvaluation => {
  const { item, severityTable, waivers } = input;

  const changesById = new Map<string, CodeChange>();
  for (const change of input.changes) if (!changesById.has(change.id)) changesById.set(change.id, change);
  const changes = [...changesById.values()];

  const scope = buildScope(item, changes);
  const testCaseKeys = [...new Set(item.testCaseKeys)].sort(compareIssueKeys);
  const pairs = testCaseKeys.map((testCaseKey) =>
    evaluatePair(item.key, item.fingerprint, testCaseKey, input.verifications, changes, changesById, scope),
  );

  const drafts: FindingDraft[] = [];
  for (const pair of pairs) {
    if (pair.latest === null) continue;
    if (pair.state === 'FAILED') drafts.push(failedFinding(item.key, pair, pair.latest));
    if (pair.triggering.length > 0) drafts.push(staleFinding(item.key, pair, pair.latest));
    if (pair.drift) drafts.push(driftFinding(item.key, item.fingerprint, pair, pair.latest));
  }
  const itemLevel =
    item.kind === 'REQ'
      ? missingFinding(item.key, pairs)
      : unverifiedRiskControlFinding(item.key, item.fingerprint, pairs);
  if (itemLevel) drafts.push(itemLevel);

  const findings = drafts.map((draft) => finalize(draft, item.safetyClass, severityTable, waivers)).sort(compareFindings);

  let status: VerificationStatus;
  if (pairs.length === 0 || pairs.some((pair) => pair.state === 'FAILED' || pair.state === 'NO_RUN')) {
    status = 'UNVERIFIED';
  } else if (pairs.some((pair) => pair.state === 'STALE')) {
    status = 'STALE';
  } else {
    status = 'VERIFIED';
  }

  return {
    key: item.key,
    kind: item.kind,
    safetyClass: item.safetyClass,
    status,
    reason: status === 'VERIFIED' ? verifiedReason(pairs) : (findings[0]?.explanation ?? ''),
    findings,
    blocking: findings.some((finding) => finding.blocking),
    testCases: pairs.map(({ testCaseKey, state, latest }) => ({ testCaseKey, state, latest })),
  };
};

/** R5: a commit that references no requirement, risk control or change request. */
export const evaluateChange = (input: ChangeInput): Finding | null => {
  const { change, tracedKeys } = input;
  if (change.issueKeys.some((key) => tracedKeys.has(key))) return null;

  const explanation =
    change.issueKeys.length === 0
      ? `Commit ${shortSha(change.commitSha)} in ${change.repo} does not reference any work item.`
      : `Commit ${shortSha(change.commitSha)} in ${change.repo} references ${joinKeys(change.issueKeys)}, ` +
        'which is not a requirement, risk control or change request.';

  return finalize(
    {
      ruleId: 'R5_UNTRACED_CHANGE',
      subjectType: 'change',
      subjectKey: change.id,
      testCaseKey: null,
      causeKey: stableKey(['R5', change.id]),
      explanation,
      evidence: [commitEvidence(change, change.paths)],
    },
    input.safetyClass,
    input.severityTable,
    input.waivers,
  );
};
