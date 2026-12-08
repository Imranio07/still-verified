import type { CodeChange, ScopeRule, TraceItem } from './types';

/**
 * Trace scope: the code paths that belong to a requirement or risk control.
 *
 * The scope is inferred from commits that reference the work item key, then
 * corrected by manual include and exclude rules. Exclude always wins. Inferred
 * paths belong to the repository of the commit they came from, so a file with
 * the same name in another repository is not in scope.
 */

export interface TraceScope {
  /** Repository to the paths inferred for it. */
  inferred: ReadonlyMap<string, ReadonlySet<string>>;
  includes: readonly ScopeRule[];
  excludes: readonly ScopeRule[];
}

/** Repository paths are compared with forward slashes and no leading "./" or "/". */
export const normalizePath = (path: string): string =>
  path
    .trim()
    .replace(/\\/g, '/')
    .replace(/^(\.\/)+/, '')
    .replace(/^\/+/, '');

const REGEX_SPECIAL = /[.+^${}()|[\]\\]/g;
const compiled = new Map<string, RegExp>();

const compilePattern = (pattern: string): RegExp => {
  const cached = compiled.get(pattern);
  if (cached) return cached;

  const hasWildcard = /[*?]/.test(pattern);
  let source = '';
  for (let i = 0; i < pattern.length; i += 1) {
    const char = pattern[i] as string;
    if (char === '*') {
      if (pattern[i + 1] === '*') {
        // "**/" matches any number of directories, including none.
        if (pattern[i + 2] === '/') {
          source += '(?:.*/)?';
          i += 2;
        } else {
          source += '.*';
          i += 1;
        }
      } else {
        source += '[^/]*';
      }
    } else if (char === '?') {
      source += '[^/]';
    } else {
      source += char.replace(REGEX_SPECIAL, '\\$&');
    }
  }

  let regex: RegExp;
  if (pattern.endsWith('/')) {
    // "src/units/" covers everything below that directory.
    regex = new RegExp(`^${source}.*$`);
  } else if (!hasWildcard) {
    // "src/units" covers the file itself or, as a directory, everything below it.
    regex = new RegExp(`^${source}(?:/.*)?$`);
  } else {
    regex = new RegExp(`^${source}$`);
  }
  compiled.set(pattern, regex);
  return regex;
};

export const pathMatchesPattern = (pattern: string, path: string): boolean => {
  const normalizedPattern = normalizePath(pattern);
  if (normalizedPattern === '') return false;
  return compilePattern(normalizedPattern).test(normalizePath(path));
};

/** Paths changed by commits that reference the work item key, per repository. */
export const inferScopePaths = (itemKey: string, changes: readonly CodeChange[]): Map<string, Set<string>> => {
  const byRepo = new Map<string, Set<string>>();
  for (const change of changes) {
    if (!change.issueKeys.includes(itemKey)) continue;
    let paths = byRepo.get(change.repo);
    if (!paths) {
      paths = new Set<string>();
      byRepo.set(change.repo, paths);
    }
    for (const path of change.paths) {
      const normalized = normalizePath(path);
      if (normalized !== '') paths.add(normalized);
    }
  }
  return byRepo;
};

export const buildScope = (item: TraceItem, changes: readonly CodeChange[]): TraceScope => ({
  inferred: inferScopePaths(item.key, changes),
  includes: item.manualScope.filter((rule) => rule.mode === 'include'),
  excludes: item.manualScope.filter((rule) => rule.mode === 'exclude'),
});

const ruleApplies = (rule: ScopeRule, repo: string, path: string): boolean =>
  (rule.repo === null || rule.repo === repo) && pathMatchesPattern(rule.pattern, path);

export const isInScope = (scope: TraceScope, repo: string, path: string): boolean => {
  const normalized = normalizePath(path);
  if (normalized === '') return false;
  if (scope.excludes.some((rule) => ruleApplies(rule, repo, normalized))) return false;
  if (scope.inferred.get(repo)?.has(normalized)) return true;
  return scope.includes.some((rule) => ruleApplies(rule, repo, normalized));
};

/** The subset of `paths` that belongs to the scope: normalized, unique, in input order. */
export const pathsInScope = (scope: TraceScope, repo: string, paths: readonly string[]): string[] => {
  const result: string[] = [];
  const seen = new Set<string>();
  for (const path of paths) {
    const normalized = normalizePath(path);
    if (seen.has(normalized)) continue;
    seen.add(normalized);
    if (isInScope(scope, repo, normalized)) result.push(normalized);
  }
  return result;
};
