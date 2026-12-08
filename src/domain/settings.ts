import { isSafetyClass, normalizeSeverityTable } from '../engine/severity';
import type { SafetyClass, SeverityTable } from '../engine/types';

/**
 * App settings and the mapping from Jira work items to the roles the engine
 * understands. Pure: stored values are validated here before anything uses them.
 */

export const ITEM_KINDS = ['REQ', 'RC', 'TC', 'CR'] as const;
/** Requirement, risk control, test case, change request. */
export type ItemKind = (typeof ITEM_KINDS)[number];

export interface KindMapping {
  /** Work type names per role, compared without regard to case. */
  issueTypes: Record<ItemKind, string[]>;
  /** Labels per role. The fallback when custom work types cannot be created. */
  labels: Record<ItemKind, string[]>;
  /** Link type names that mean "test case verifies requirement or risk control". */
  verifyLinkTypes: string[];
}

export interface AppSettings {
  mapping: KindMapping;
  severityTable: SeverityTable;
  /** Used for projects without an explicit class. The strictest class by default. */
  defaultSafetyClass: SafetyClass;
  projectSafetyClass: Record<string, SafetyClass>;
}

export const DEFAULT_MAPPING: KindMapping = {
  issueTypes: {
    REQ: ['Requirement'],
    RC: ['Risk Control'],
    TC: ['Test Case'],
    CR: ['Change Request'],
  },
  labels: {
    REQ: ['sv-requirement'],
    RC: ['sv-risk-control'],
    TC: ['sv-test-case'],
    CR: ['sv-change-request'],
  },
  verifyLinkTypes: ['Verifies', 'Relates'],
};

const MAX_NAMES = 20;
const MAX_NAME_CHARS = 100;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const cleanNames = (value: unknown, fallback: readonly string[]): string[] => {
  if (!Array.isArray(value)) return [...fallback];
  const names: string[] = [];
  for (const entry of value) {
    if (typeof entry !== 'string') continue;
    const name = entry.trim().slice(0, MAX_NAME_CHARS);
    if (name === '') continue;
    if (!names.some((existing) => existing.toLowerCase() === name.toLowerCase())) names.push(name);
    if (names.length === MAX_NAMES) break;
  }
  return names;
};

const cleanKindNames = (value: unknown, fallback: Record<ItemKind, string[]>): Record<ItemKind, string[]> => {
  const source = isRecord(value) ? value : {};
  const result = {} as Record<ItemKind, string[]>;
  for (const kind of ITEM_KINDS) result[kind] = cleanNames(source[kind], fallback[kind]);
  return result;
};

export const normalizeMapping = (value: unknown): KindMapping => {
  const source = isRecord(value) ? value : {};
  return {
    issueTypes: cleanKindNames(source.issueTypes, DEFAULT_MAPPING.issueTypes),
    labels: cleanKindNames(source.labels, DEFAULT_MAPPING.labels),
    verifyLinkTypes: cleanNames(source.verifyLinkTypes, DEFAULT_MAPPING.verifyLinkTypes),
  };
};

const PROJECT_KEY = /^[A-Z][A-Z0-9_]{1,9}$/;

/** Builds valid settings from whatever is stored. Anything missing or damaged falls back to the default. */
export const normalizeSettings = (value: unknown): AppSettings => {
  const source = isRecord(value) ? value : {};
  const projectSafetyClass: Record<string, SafetyClass> = {};
  if (isRecord(source.projectSafetyClass)) {
    for (const [projectKey, safetyClass] of Object.entries(source.projectSafetyClass)) {
      if (PROJECT_KEY.test(projectKey) && isSafetyClass(safetyClass)) projectSafetyClass[projectKey] = safetyClass;
    }
  }
  return {
    mapping: normalizeMapping(source.mapping),
    severityTable: normalizeSeverityTable(source.severityTable),
    defaultSafetyClass: isSafetyClass(source.defaultSafetyClass) ? source.defaultSafetyClass : 'C',
    projectSafetyClass,
  };
};

export const DEFAULT_SETTINGS: AppSettings = normalizeSettings(undefined);

const includesName = (names: readonly string[], name: string): boolean => {
  const wanted = name.trim().toLowerCase();
  return wanted !== '' && names.some((entry) => entry.toLowerCase() === wanted);
};

/** Roles are checked in this order, so an ambiguous work item gets a predictable role. */
const CLASSIFY_ORDER: readonly ItemKind[] = ['TC', 'RC', 'REQ', 'CR'];

/** The role of a work item, or null when it takes no part in verification. The work type wins over labels. */
export const classifyIssue = (mapping: KindMapping, issueTypeName: string, labels: readonly string[]): ItemKind | null => {
  for (const kind of CLASSIFY_ORDER) {
    if (includesName(mapping.issueTypes[kind], issueTypeName)) return kind;
  }
  for (const kind of CLASSIFY_ORDER) {
    if (labels.some((label) => includesName(mapping.labels[kind], label))) return kind;
  }
  return null;
};

export const isMappedIssueType = (mapping: KindMapping, issueTypeName: string): boolean =>
  ITEM_KINDS.some((kind) => includesName(mapping.issueTypes[kind], issueTypeName));

export const isVerifyLinkType = (mapping: KindMapping, linkTypeName: string): boolean =>
  includesName(mapping.verifyLinkTypes, linkTypeName);

export const resolveSafetyClass = (
  settings: AppSettings,
  projectKey: string,
  override: SafetyClass | null,
): SafetyClass => override ?? settings.projectSafetyClass[projectKey] ?? settings.defaultSafetyClass;
