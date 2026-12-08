export * from './types';
export { compareOrder, isAfter } from './order';
export type { Ordered } from './order';
export { sha256Hex, stableKey } from './hash';
export { buildScope, inferScopePaths, isInScope, normalizePath, pathMatchesPattern, pathsInScope } from './scope';
export type { TraceScope } from './scope';
export { adfToText, computeFingerprint, normalizeText } from './fingerprint';
export { DEFAULT_SEVERITY_TABLE, isSafetyClass, normalizeSeverityTable, resolveSeverity } from './severity';
export { changeId, compareIssueKeys, evaluateChange, evaluateItem, shortSha } from './evaluate';
