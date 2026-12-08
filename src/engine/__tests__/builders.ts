import { changeId, DEFAULT_SEVERITY_TABLE, evaluateItem, sha256Hex } from '../index';
import type {
  CodeChange,
  ItemEvaluation,
  RuleId,
  RunResult,
  SafetyClass,
  ScopeRule,
  SeverityTable,
  TraceItem,
  TraceKind,
  Verification,
  Waiver,
} from '../index';

/** Test data builders. All data is fictional (LabAlert demo product). */

export const REPO = 'labalert-core';
export const GLUCOSE = 'src/units/glucose.ts';
export const FP_V1 = 'fingerprint-v1';
export const FP_V2 = 'fingerprint-v2';

const BASE = Date.UTC(2026, 10, 2, 9, 0, 0);
/** Minutes after an arbitrary fixed start, as epoch milliseconds. */
export const at = (minutes: number): number => BASE + minutes * 60_000;

/** A stable 40-character commit hash derived from a readable label. */
export const sha = (label: string): string => sha256Hex(label).slice(0, 40);

export const change = (
  label: string,
  options: { at: number; seq?: number; paths?: string[]; keys?: string[]; repo?: string; author?: string },
): CodeChange => {
  const repo = options.repo ?? REPO;
  return {
    id: changeId(repo, sha(label)),
    repo,
    commitSha: sha(label),
    committedAt: options.at,
    seq: options.seq ?? options.at,
    author: options.author ?? 'Dana Developer',
    paths: options.paths ?? [],
    issueKeys: options.keys ?? [],
  };
};

export const run = (
  id: string,
  options: {
    tc: string;
    target: string;
    commit: string;
    at: number;
    seq?: number;
    result?: RunResult;
    fingerprint?: string | null;
    repo?: string;
  },
): Verification => ({
  id,
  testCaseKey: options.tc,
  targetKey: options.target,
  repo: options.repo ?? REPO,
  commitSha: sha(options.commit),
  result: options.result ?? 'passed',
  executedAt: options.at,
  seq: options.seq ?? options.at,
  runId: `ci-${id}`,
  source: 'unit-test',
  targetFingerprint: options.fingerprint === undefined ? FP_V1 : options.fingerprint,
});

export const item = (
  key: string,
  options: {
    kind?: TraceKind;
    safetyClass?: SafetyClass;
    fingerprint?: string | null;
    tcs?: string[];
    scope?: ScopeRule[];
  } = {},
): TraceItem => ({
  key,
  kind: options.kind ?? 'REQ',
  safetyClass: options.safetyClass ?? 'C',
  fingerprint: options.fingerprint === undefined ? FP_V1 : options.fingerprint,
  testCaseKeys: options.tcs ?? [],
  manualScope: options.scope ?? [],
});

export const waiver = (id: string, ruleId: RuleId, subjectKey: string, causeKey: string): Waiver => ({
  id,
  ruleId,
  subjectKey,
  causeKey,
  rationale: 'Accepted for unit test',
  acceptedBy: 'qa-lead',
  acceptedAt: at(500),
});

export const evaluate = (
  traceItem: TraceItem,
  verifications: Verification[] = [],
  changes: CodeChange[] = [],
  extra: { waivers?: Waiver[]; severityTable?: SeverityTable } = {},
): ItemEvaluation =>
  evaluateItem({
    item: traceItem,
    verifications,
    changes,
    waivers: extra.waivers ?? [],
    severityTable: extra.severityTable ?? DEFAULT_SEVERITY_TABLE,
  });

export const ruleIds = (evaluation: ItemEvaluation): RuleId[] => evaluation.findings.map((finding) => finding.ruleId);
