import { RULE_IDS, SAFETY_CLASSES } from './types';
import type { RuleId, SafetyClass, Severity, SeverityTable } from './types';

const row = (blockers: readonly RuleId[]): Record<RuleId, Severity> => {
  const result = {} as Record<RuleId, Severity>;
  for (const ruleId of RULE_IDS) result[ruleId] = blockers.includes(ruleId) ? 'blocker' : 'warning';
  return result;
};

/**
 * Default severity by safety class.
 *   C: everything blocks except untraced changes.
 *   B: an unverified risk control and a failed verification block.
 *   A: warnings only.
 */
export const DEFAULT_SEVERITY_TABLE: SeverityTable = {
  A: row([]),
  B: row(['R3_UNVERIFIED_RISK_CONTROL', 'R6_FAILED_VERIFICATION']),
  C: row([
    'R1_STALE_VERIFICATION',
    'R2_REQUIREMENT_DRIFT',
    'R3_UNVERIFIED_RISK_CONTROL',
    'R4_MISSING_VERIFICATION',
    'R6_FAILED_VERIFICATION',
  ]),
};

export const resolveSeverity = (table: SeverityTable, safetyClass: SafetyClass, ruleId: RuleId): Severity =>
  table[safetyClass][ruleId];

export const isSafetyClass = (value: unknown): value is SafetyClass =>
  typeof value === 'string' && (SAFETY_CLASSES as readonly string[]).includes(value);

const isSeverity = (value: unknown): value is Severity => value === 'blocker' || value === 'warning';

/**
 * Builds a complete table from stored settings. Unknown or missing cells fall
 * back to the default, so a partial or damaged setting can never switch a
 * rule off by accident.
 */
export const normalizeSeverityTable = (input: unknown): SeverityTable => {
  const table = {} as SeverityTable;
  const source = typeof input === 'object' && input !== null ? (input as Record<string, unknown>) : {};
  for (const safetyClass of SAFETY_CLASSES) {
    const sourceRow =
      typeof source[safetyClass] === 'object' && source[safetyClass] !== null
        ? (source[safetyClass] as Record<string, unknown>)
        : {};
    const resultRow = {} as Record<RuleId, Severity>;
    for (const ruleId of RULE_IDS) {
      const value = sourceRow[ruleId];
      resultRow[ruleId] = isSeverity(value) ? value : DEFAULT_SEVERITY_TABLE[safetyClass][ruleId];
    }
    table[safetyClass] = resultRow;
  }
  return table;
};
