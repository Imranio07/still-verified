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
  /**
   * Jira work type ids per role. Ids, not names: Jira translates work type
   * names into the language of whoever reads them, so a name is not a stable key.
   */
  issueTypeIds: Record<ItemKind, string[]>;
  /** Labels per role. The fallback when custom work types cannot be created. Labels are never translated. */
  labels: Record<ItemKind, string[]>;
  /** Link type ids that mean "test case verifies requirement or risk control". */
  verifyLinkTypeIds: string[];
  /**
   * Link type names, used only while no link type id is configured. This lets a
   * site work with the built-in "Relates" link before anything is set up.
   */
  verifyLinkTypeNames: string[];
}

export interface AppSettings {
  mapping: KindMapping;
  severityTable: SeverityTable;
  /** Used for projects without an explicit class. The strictest class by default. */
  defaultSafetyClass: SafetyClass;
  projectSafetyClass: Record<string, SafetyClass>;
}

export const DEFAULT_MAPPING: KindMapping = {
  // Empty until an administrator or the demo loader picks the work types.
  issueTypeIds: { REQ: [], RC: [], TC: [], CR: [] },
  labels: {
    REQ: ['sv-requirement'],
    RC: ['sv-risk-control'],
    TC: ['sv-test-case'],
    CR: ['sv-change-request'],
  },
  verifyLinkTypeIds: [],
  verifyLinkTypeNames: ['Verifies', 'Relates'],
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

const JIRA_ID = /^[A-Za-z0-9_-]{1,64}$/;

/** Jira ids are compared exactly. Numbers are accepted because stored JSON may carry them as such. */
const cleanIds = (value: unknown, fallback: readonly string[]): string[] => {
  if (!Array.isArray(value)) return [...fallback];
  const ids: string[] = [];
  for (const entry of value) {
    const id = typeof entry === 'number' ? String(entry) : typeof entry === 'string' ? entry.trim() : '';
    if (!JIRA_ID.test(id) || ids.includes(id)) continue;
    ids.push(id);
    if (ids.length === MAX_NAMES) break;
  }
  return ids;
};

const cleanPerKind = (
  value: unknown,
  fallback: Record<ItemKind, string[]>,
  clean: (entry: unknown, fallbackList: readonly string[]) => string[],
): Record<ItemKind, string[]> => {
  const source = isRecord(value) ? value : {};
  const result = {} as Record<ItemKind, string[]>;
  for (const kind of ITEM_KINDS) result[kind] = clean(source[kind], fallback[kind]);
  return result;
};

export const normalizeMapping = (value: unknown): KindMapping => {
  const source = isRecord(value) ? value : {};
  return {
    issueTypeIds: cleanPerKind(source.issueTypeIds, DEFAULT_MAPPING.issueTypeIds, cleanIds),
    labels: cleanPerKind(source.labels, DEFAULT_MAPPING.labels, cleanNames),
    verifyLinkTypeIds: cleanIds(source.verifyLinkTypeIds, DEFAULT_MAPPING.verifyLinkTypeIds),
    verifyLinkTypeNames: cleanNames(source.verifyLinkTypeNames, DEFAULT_MAPPING.verifyLinkTypeNames),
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

/**
 * The role of a work item, or null when it takes no part in verification.
 * The work type id wins over labels.
 */
export const classifyIssue = (mapping: KindMapping, issueTypeId: string, labels: readonly string[]): ItemKind | null => {
  for (const kind of CLASSIFY_ORDER) {
    if (issueTypeId !== '' && mapping.issueTypeIds[kind].includes(issueTypeId)) return kind;
  }
  for (const kind of CLASSIFY_ORDER) {
    if (labels.some((label) => includesName(mapping.labels[kind], label))) return kind;
  }
  return null;
};

export const isMappedIssueType = (mapping: KindMapping, issueTypeId: string): boolean =>
  issueTypeId !== '' && ITEM_KINDS.some((kind) => mapping.issueTypeIds[kind].includes(issueTypeId));

export interface LinkTypeRef {
  id?: string;
  name?: string;
}

/** By id once ids are configured. Names are only the starting fallback. */
export const isVerifyLinkType = (mapping: KindMapping, linkType: LinkTypeRef): boolean => {
  if (mapping.verifyLinkTypeIds.length > 0) {
    return typeof linkType.id === 'string' && mapping.verifyLinkTypeIds.includes(linkType.id);
  }
  return includesName(mapping.verifyLinkTypeNames, linkType.name ?? '');
};

export const resolveSafetyClass = (
  settings: AppSettings,
  projectKey: string,
  override: SafetyClass | null,
): SafetyClass => override ?? settings.projectSafetyClass[projectKey] ?? settings.defaultSafetyClass;

/** Labels that override the project safety class on one work item: sv-class-a, sv-class-b, sv-class-c. */
const CLASS_LABEL = /^sv-class-([abc])$/i;

/**
 * The safety class a work item asks for through its labels, or null. When
 * several class labels are present the strictest wins, so a leftover label can
 * never relax a work item by accident.
 */
export const safetyClassFromLabels = (labels: readonly string[]): SafetyClass | null => {
  let result: SafetyClass | null = null;
  for (const label of labels) {
    const match = CLASS_LABEL.exec(label.trim());
    if (!match) continue;
    const found = (match[1] as string).toUpperCase() as SafetyClass;
    if (result === null || found > result) result = found;
  }
  return result;
};
