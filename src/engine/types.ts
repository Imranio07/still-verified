/**
 * Domain types of the rule engine.
 *
 * Nothing in `src/engine` imports a Forge package, so the engine behaves the
 * same in unit tests and in production. All timestamps are epoch milliseconds.
 */

export const SAFETY_CLASSES = ['A', 'B', 'C'] as const;
/** IEC 62304 software safety class. C is the strictest. */
export type SafetyClass = (typeof SAFETY_CLASSES)[number];

/** Work items whose verification the engine evaluates. */
export type TraceKind = 'REQ' | 'RC';

export const RULE_IDS = [
  'R1_STALE_VERIFICATION',
  'R2_REQUIREMENT_DRIFT',
  'R3_UNVERIFIED_RISK_CONTROL',
  'R4_MISSING_VERIFICATION',
  'R5_UNTRACED_CHANGE',
  'R6_FAILED_VERIFICATION',
] as const;
export type RuleId = (typeof RULE_IDS)[number];

export type Severity = 'blocker' | 'warning';
export type SeverityTable = Record<SafetyClass, Record<RuleId, Severity>>;

export type VerificationStatus = 'VERIFIED' | 'STALE' | 'UNVERIFIED';
export type RunResult = 'passed' | 'failed' | 'skipped';

/** One commit reported by CI or by the demo simulator. */
export interface CodeChange {
  /** Stable identity: `${repo}@${commitSha}`. */
  id: string;
  repo: string;
  commitSha: string;
  committedAt: number;
  /** Arrival order. Breaks ties between events that carry the same time. */
  seq: number;
  author: string;
  paths: string[];
  /** Work item keys found in the commit message. */
  issueKeys: string[];
}

/** One recorded run of a test case against one requirement or risk control. */
export interface Verification {
  id: string;
  testCaseKey: string;
  targetKey: string;
  repo: string;
  commitSha: string;
  result: RunResult;
  executedAt: number;
  seq: number;
  runId: string;
  source: string;
  /** Fingerprint of the target's text when the run was recorded. */
  targetFingerprint: string | null;
}

/** Manual correction of the inferred trace scope. */
export interface ScopeRule {
  /** Path, directory ("src/units/") or glob ("src/**\/*.ts"). */
  pattern: string;
  mode: 'include' | 'exclude';
  /** Repository the rule applies to. Null means every repository. */
  repo: string | null;
}

export interface TraceItem {
  key: string;
  kind: TraceKind;
  /** Already resolved: work item override, else project default. */
  safetyClass: SafetyClass;
  /** Fingerprint of the current text. Null when the text could not be read. */
  fingerprint: string | null;
  /** Test cases linked as verifying this item. */
  testCaseKeys: string[];
  manualScope: ScopeRule[];
}

/** A recorded decision to accept a finding. Only active waivers reach the engine. */
export interface Waiver {
  id: string;
  ruleId: RuleId;
  /** Work item key, or change id for R5. */
  subjectKey: string;
  /** The exact cause that was accepted. A new cause is not covered. */
  causeKey: string;
  rationale: string;
  acceptedBy: string;
  acceptedAt: number;
}

export type EvidenceRef =
  | {
      type: 'commit';
      changeId: string;
      repo: string;
      commitSha: string;
      committedAt: number;
      author: string;
      /** Paths relevant to the finding, capped. */
      paths: string[];
      totalPaths: number;
    }
  | {
      type: 'verification';
      verificationId: string;
      testCaseKey: string;
      repo: string;
      commitSha: string;
      result: RunResult;
      executedAt: number;
      runId: string;
      source: string;
    }
  | { type: 'testCase'; testCaseKey: string }
  | { type: 'fingerprint'; verified: string | null; current: string | null };

export interface Finding {
  ruleId: RuleId;
  subjectType: 'item' | 'change';
  /** Work item key, or change id for R5. */
  subjectKey: string;
  /** Test case the finding is about, when it concerns a single one. */
  testCaseKey: string | null;
  /** Deterministic identity of the cause. Used for waivers and the audit trail. */
  causeKey: string;
  severity: Severity;
  waived: boolean;
  waiverId: string | null;
  /** True when the finding is a blocker and has not been waived. */
  blocking: boolean;
  explanation: string;
  evidence: EvidenceRef[];
}

export type PairState = 'VALID' | 'STALE' | 'FAILED' | 'NO_RUN';

/** Verification state of one (work item, test case) pair. */
export interface PairEvaluation {
  testCaseKey: string;
  state: PairState;
  /** Latest run that passed or failed. Skipped runs are not evidence. */
  latest: Verification | null;
}

export interface ItemEvaluation {
  key: string;
  kind: TraceKind;
  safetyClass: SafetyClass;
  status: VerificationStatus;
  /** One sentence that explains the status. */
  reason: string;
  findings: Finding[];
  blocking: boolean;
  testCases: PairEvaluation[];
}

export interface ItemInput {
  item: TraceItem;
  /** Runs recorded against this item. Runs for other items are ignored. */
  verifications: readonly Verification[];
  /**
   * Candidate changes: commits that reference the item, commits that touch its
   * scope, and the commits its runs were executed on.
   */
  changes: readonly CodeChange[];
  waivers: readonly Waiver[];
  severityTable: SeverityTable;
}

export interface ChangeInput {
  change: CodeChange;
  /** Keys of all known requirements, risk controls and change requests. */
  tracedKeys: ReadonlySet<string>;
  /** Class used to pick the severity. Usually the project default. */
  safetyClass: SafetyClass;
  waivers: readonly Waiver[];
  severityTable: SeverityTable;
}
