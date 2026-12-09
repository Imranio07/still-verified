import api, { route } from '@forge/api';
import { chunk } from '../storage/db';
import { callJira } from './jira';

/**
 * What the signed-in user may see and do, asked of Jira on their behalf.
 * Still Verified? reads its own tables as the app, so every screen, action and
 * tool checks these before it shows or changes anything.
 */

type PermissionAnswer = { permissions?: Record<string, { havePermission?: boolean } | undefined> };

/** Jira checks at most this many work items in one bulk request. */
const BULK_ISSUE_LIMIT = 1000;

export const issueAccess = async (issueKey: string): Promise<{ browse: boolean; edit: boolean }> => {
  const result = await callJira<PermissionAnswer>(
    api.asUser(),
    route`/rest/api/3/mypermissions?issueKey=${issueKey}&permissions=BROWSE_PROJECTS,EDIT_ISSUES`,
  );
  const granted = (key: string) => result.ok && result.data?.permissions?.[key]?.havePermission === true;
  return { browse: granted('BROWSE_PROJECTS'), edit: granted('EDIT_ISSUES') };
};

/** True when the signed-in user may edit the work item. Decisions are recorded only by such users. */
export const canEditIssue = async (issueKey: string): Promise<boolean> => (await issueAccess(issueKey)).edit;

export const canBrowseProject = async (projectKey: string): Promise<boolean> => {
  const result = await callJira<PermissionAnswer>(
    api.asUser(),
    route`/rest/api/3/mypermissions?projectKey=${projectKey}&permissions=BROWSE_PROJECTS`,
  );
  return result.ok && result.data?.permissions?.BROWSE_PROJECTS?.havePermission === true;
};

/**
 * The work items among `issueIds` that the signed-in user can see, issue
 * security levels included. A failed check hides everything it covered.
 */
export const visibleIssueIds = async (issueIds: readonly string[]): Promise<Set<string>> => {
  const visible = new Set<string>();
  const numeric = [...new Set(issueIds)].filter((id) => /^[1-9][0-9]{0,17}$/.test(id));
  for (const part of chunk(numeric, BULK_ISSUE_LIMIT)) {
    const result = await callJira<{ projectPermissions?: Array<{ permission?: string; issues?: Array<number | string> }> }>(
      api.asUser(),
      route`/rest/api/3/permissions/check`,
      { method: 'POST', body: { projectPermissions: [{ permissions: ['BROWSE_PROJECTS'], issues: part.map(Number) }] } },
    );
    if (!result.ok) {
      console.warn(`access: bulk permission check failed (status ${result.status})`);
      continue;
    }
    for (const entry of result.data?.projectPermissions ?? []) {
      if (entry.permission !== 'BROWSE_PROJECTS') continue;
      for (const id of entry.issues ?? []) visible.add(String(id));
    }
  }
  return visible;
};

/** Keeps only the records the signed-in user can see. */
export const visibleOnly = async <T extends { issueId: string }>(items: readonly T[]): Promise<T[]> => {
  if (items.length === 0) return [];
  const visible = await visibleIssueIds(items.map((item) => item.issueId));
  return items.filter((item) => visible.has(item.issueId));
};
