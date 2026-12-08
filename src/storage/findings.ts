import type { Finding, RuleId, SafetyClass, Waiver } from '../engine/types';
import { execute, query, queryIn, toNumber } from './db';

/**
 * Findings are the audit trail of the engine: a row is opened when a rule
 * starts to fire for a cause and resolved when it stops. Rows are never
 * deleted. Waivers are kept the same way: revoked, not removed.
 */

interface FindingRow {
  id: string | number;
  rule_id: string;
  subject_key: string;
  cause_key: string;
  severity: string;
  waiver_id: string | number | null;
  blocking: number;
}

const identity = (ruleId: string, causeKey: string): string => `${ruleId}|${causeKey}`;

/** Evidence is stored as JSON text. Very long lists are cut so one finding stays small. */
const EVIDENCE_ITEM_LIMIT = 50;

const serializeEvidence = (finding: Finding): string =>
  JSON.stringify({
    items: finding.evidence.slice(0, EVIDENCE_ITEM_LIMIT),
    total: finding.evidence.length,
  });

export interface FindingSync {
  opened: number;
  resolved: number;
}

/**
 * Brings the open findings of one subject in line with a fresh evaluation:
 * new causes are opened, causes that no longer apply are resolved, and the
 * severity and waiver state of the rest are refreshed.
 */
export const syncFindings = async (
  subjectKey: string,
  findings: readonly Finding[],
  safetyClass: SafetyClass,
  now: number,
): Promise<FindingSync> => {
  const openRows = await query<FindingRow>(
    `SELECT id, rule_id, subject_key, cause_key, severity, waiver_id, blocking
       FROM findings WHERE subject_key = ? AND resolved_at IS NULL`,
    [subjectKey],
  );
  const open = new Map(openRows.map((row) => [identity(row.rule_id, row.cause_key), row]));
  const current = new Map(findings.map((finding) => [identity(finding.ruleId, finding.causeKey), finding]));

  let opened = 0;
  let resolved = 0;

  for (const [key, row] of open) {
    const finding = current.get(key);
    if (!finding) {
      await execute('UPDATE findings SET resolved_at = ? WHERE id = ?', [now, toNumber(row.id)]);
      resolved += 1;
      continue;
    }
    const waiverId = finding.waiverId === null ? null : Number(finding.waiverId);
    const storedWaiverId = row.waiver_id === null ? null : toNumber(row.waiver_id);
    if (row.severity !== finding.severity || storedWaiverId !== waiverId || (row.blocking === 1) !== finding.blocking) {
      await execute('UPDATE findings SET severity = ?, waiver_id = ?, blocking = ? WHERE id = ?', [
        finding.severity,
        waiverId,
        finding.blocking ? 1 : 0,
        toNumber(row.id),
      ]);
    }
  }

  for (const [key, finding] of current) {
    if (open.has(key)) continue;
    await execute(
      `INSERT INTO findings
         (rule_id, subject_type, subject_key, tc_key, cause_key, severity, safety_class, waiver_id, blocking,
          explanation, evidence, opened_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        finding.ruleId,
        finding.subjectType,
        finding.subjectKey,
        finding.testCaseKey,
        finding.causeKey,
        finding.severity,
        safetyClass,
        finding.waiverId === null ? null : Number(finding.waiverId),
        finding.blocking ? 1 : 0,
        finding.explanation,
        serializeEvidence(finding),
        now,
      ],
    );
    opened += 1;
  }

  return { opened, resolved };
};

/** Closes every open finding of a subject, for example when its work item is deleted. */
export const resolveAllFindings = async (subjectKey: string, now: number): Promise<void> => {
  await execute('UPDATE findings SET resolved_at = ? WHERE subject_key = ? AND resolved_at IS NULL', [now, subjectKey]);
};

interface WaiverRow {
  id: string | number;
  rule_id: string;
  subject_key: string;
  cause_key: string;
  rationale: string;
  accepted_by: string;
  accepted_at: string | number;
}

/** Waivers that have not been revoked, for the given work items or change ids. */
export const getActiveWaivers = async (subjectKeys: readonly string[]): Promise<Map<string, Waiver[]>> => {
  const rows = await queryIn<WaiverRow>(
    subjectKeys,
    (inList) =>
      `SELECT id, rule_id, subject_key, cause_key, rationale, accepted_by, accepted_at
         FROM waivers WHERE subject_key IN (${inList}) AND revoked_at IS NULL`,
  );
  const grouped = new Map<string, Waiver[]>();
  for (const row of rows) {
    const waiver: Waiver = {
      id: String(row.id),
      ruleId: row.rule_id as RuleId,
      subjectKey: row.subject_key,
      causeKey: row.cause_key,
      rationale: row.rationale,
      acceptedBy: row.accepted_by,
      acceptedAt: toNumber(row.accepted_at),
    };
    const list = grouped.get(row.subject_key);
    if (list) list.push(waiver);
    else grouped.set(row.subject_key, [waiver]);
  }
  return grouped;
};

export const countOpenFindings = async (): Promise<{ open: number; blocking: number }> => {
  const [row] = await query<{ total: string | number; blocking: string | number | null }>(
    'SELECT COUNT(*) AS total, SUM(blocking) AS blocking FROM findings WHERE resolved_at IS NULL',
  );
  return { open: toNumber(row?.total), blocking: toNumber(row?.blocking) };
};
