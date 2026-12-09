import api, { route } from '@forge/api';
import { classifyIssue, isVerifyLinkType, safetyClassFromLabels } from '../domain/settings';
import type { AppSettings, ItemKind } from '../domain/settings';
import { adfToText, computeFingerprint } from '../engine/fingerprint';
import {
  deleteItem,
  getItemsByIssueId,
  getItemsByKeys,
  getTargetsForTestCases,
  replaceLinksForTarget,
  replaceLinksForTestCase,
  setSafetyClassOverride,
  upsertItem,
} from '../storage/items';
import type { TraceItemRecord } from '../storage/items';
import { deleteStatusProperty } from './issueProperty';
import { closeFindingsFor } from './recompute';

/**
 * Keeps the projection of Jira work items in step with Jira. The projection
 * holds only what the engine needs: role, text fingerprint and "verifies" links.
 */

interface JiraLinkedIssue {
  id?: string;
  key?: string;
}

interface JiraIssueLink {
  type?: { id?: string; name?: string };
  inwardIssue?: JiraLinkedIssue;
  outwardIssue?: JiraLinkedIssue;
}

interface JiraIssue {
  id: string;
  key: string;
  fields?: {
    summary?: string;
    description?: unknown;
    issuetype?: { id?: string };
    labels?: string[];
    project?: { key?: string };
    issuelinks?: JiraIssueLink[];
  };
}

export interface SyncOutcome {
  /** Requirements and risk controls that must be re-evaluated. */
  affectedTargets: string[];
  /** Work items whose "traced" role appeared or disappeared: R5 must be re-checked for commits that reference them. */
  tracedKeysChanged: string[];
}

const emptyOutcome = (): SyncOutcome => ({ affectedTargets: [], tracedKeysChanged: [] });

const merge = (into: SyncOutcome, from: SyncOutcome): void => {
  into.affectedTargets.push(...from.affectedTargets);
  into.tracedKeysChanged.push(...from.tracedKeysChanged);
};

const isTargetKind = (kind: ItemKind | undefined): boolean => kind === 'REQ' || kind === 'RC';

/** Reads as the app: Jira events carry no user, and the projection must not depend on who triggered it. */
const fetchIssue = async (idOrKey: string): Promise<JiraIssue | null> => {
  const response = await api
    .asApp()
    .requestJira(route`/rest/api/3/issue/${idOrKey}?fields=summary,description,issuetype,labels,project,issuelinks`, {
      headers: { Accept: 'application/json' },
    });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`Jira returned ${response.status} for work item ${idOrKey}`);
  return (await response.json()) as JiraIssue;
};

/** Removes a tracked work item and reports what depends on it. */
const removeItem = async (item: TraceItemRecord, now: number): Promise<SyncOutcome> => {
  const outcome = emptyOutcome();
  if (item.kind === 'TC') {
    outcome.affectedTargets.push(...((await getTargetsForTestCases([item.issueKey])).get(item.issueKey) ?? []));
  } else {
    outcome.tracedKeysChanged.push(item.issueKey);
    if (isTargetKind(item.kind)) {
      await closeFindingsFor(item.issueKey, now);
      // A deleted work item has no property left to remove.
      if (item.propertyState !== null) await deleteStatusProperty(item.issueId);
    }
  }
  await deleteItem(item.issueKey);
  return outcome;
};

/** Called for a deleted work item, or one the app can no longer read. */
export const removeIssue = async (issueId: string, now: number): Promise<SyncOutcome> => {
  const outcome = emptyOutcome();
  for (const item of await getItemsByIssueId(issueId)) merge(outcome, await removeItem(item, now));
  return outcome;
};

/**
 * Projects one work item. `followLinks` also projects linked work items that
 * are not tracked yet, one level deep, so the order of Jira events does not matter.
 */
export const syncIssue = async (
  idOrKey: string,
  settings: AppSettings,
  now: number,
  followLinks = true,
): Promise<SyncOutcome> => {
  const outcome = emptyOutcome();
  const issue = await fetchIssue(idOrKey);
  if (issue === null) {
    // Only an id identifies a deleted work item reliably; a key lookup is the best effort for the rest.
    if (/^\d+$/.test(idOrKey)) return removeIssue(idOrKey, now);
    const byKey = (await getItemsByKeys([idOrKey])).get(idOrKey);
    return byKey ? removeItem(byKey, now) : outcome;
  }

  const fields = issue.fields ?? {};
  const kind = classifyIssue(settings.mapping, fields.issuetype?.id ?? '', fields.labels ?? []);
  const previous = await getItemsByIssueId(issue.id);

  // A moved work item has a new key. Its old row can no longer be matched by CI data.
  for (const item of previous) {
    if (item.issueKey !== issue.key) merge(outcome, await removeItem(item, now));
  }
  const existing = previous.find((item) => item.issueKey === issue.key) ?? null;

  if (kind === null) {
    if (existing) merge(outcome, await removeItem(existing, now));
    return outcome;
  }
  // A role change invalidates the old links, so start from a clean row.
  if (existing && existing.kind !== kind) merge(outcome, await removeItem(existing, now));

  const fingerprint = isTargetKind(kind)
    ? computeFingerprint({ summary: fields.summary ?? '', description: adfToText(fields.description) })
    : null;
  await upsertItem(
    {
      issueKey: issue.key,
      issueId: issue.id,
      projectKey: fields.project?.key ?? issue.key.replace(/-\d+$/, ''),
      kind,
      summary: fields.summary ?? '',
      fingerprint,
    },
    now,
  );
  if (kind !== 'TC' && (!existing || existing.kind !== kind)) outcome.tracedKeysChanged.push(issue.key);

  // A label such as sv-class-b overrides the project safety class for this work item.
  if (isTargetKind(kind)) {
    const override = safetyClassFromLabels(fields.labels ?? []);
    const stored = existing && existing.kind === kind ? existing.safetyClassOverride : null;
    if (override !== stored) await setSafetyClassOverride(issue.key, override);
  }

  if (kind === 'CR') return outcome;

  // "Verifies" links are read in both directions: with a symmetric link type
  // such as Relates, the direction carries no meaning.
  const linkedKeys = new Set<string>();
  for (const link of fields.issuelinks ?? []) {
    if (!isVerifyLinkType(settings.mapping, link.type ?? {})) continue;
    const otherKey = link.inwardIssue?.key ?? link.outwardIssue?.key;
    if (otherKey) linkedKeys.add(otherKey);
  }

  let linked = await getItemsByKeys([...linkedKeys]);
  if (followLinks) {
    const unknown = [...linkedKeys].filter((key) => !linked.has(key));
    for (const key of unknown) merge(outcome, await syncIssue(key, settings, now, false));
    if (unknown.length > 0) linked = await getItemsByKeys([...linkedKeys]);
  }

  if (kind === 'TC') {
    const targets = [...linkedKeys].filter((key) => isTargetKind(linked.get(key)?.kind));
    const change = await replaceLinksForTestCase(issue.key, targets, now);
    outcome.affectedTargets.push(...change.added, ...change.removed);
  } else {
    const testCases = [...linkedKeys].filter((key) => linked.get(key)?.kind === 'TC');
    await replaceLinksForTarget(issue.key, testCases, now);
    // The item itself: its text, its links or both may have changed.
    outcome.affectedTargets.push(issue.key);
  }
  return outcome;
};
