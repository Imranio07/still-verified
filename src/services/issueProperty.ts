import api, { route } from '@forge/api';
import type { VerificationStatus } from '../engine/types';
import { callJira } from './jira';

/**
 * A work item property that mirrors the verification status. Jira reads it
 * to decide where to show the Still Verified? section of the issue view, so
 * the section appears on requirements and risk controls and nowhere else.
 * Anyone who can see the work item can read the property: it holds only the
 * status, which the screens show to the same people anyway.
 */

export const STATUS_PROPERTY_KEY = 'still-verified';

export const propertyState = (status: VerificationStatus, blocking: boolean): string =>
  `${status}:${blocking ? 'blocking' : 'clear'}`;

/** Written as the app: the status is the app's statement, not the user's. */
export const writeStatusProperty = async (issueId: string, status: VerificationStatus, blocking: boolean): Promise<boolean> => {
  const result = await callJira(api.asApp(), route`/rest/api/3/issue/${issueId}/properties/${STATUS_PROPERTY_KEY}`, {
    method: 'PUT',
    body: { status, blocking },
  });
  if (!result.ok) console.warn(`property: status of work item ${issueId} not written (status ${result.status})`);
  return result.ok;
};

export const deleteStatusProperty = async (issueId: string): Promise<void> => {
  const result = await callJira(api.asApp(), route`/rest/api/3/issue/${issueId}/properties/${STATUS_PROPERTY_KEY}`, {
    method: 'DELETE',
  });
  if (!result.ok && result.status !== 404) {
    console.warn(`property: status of work item ${issueId} not removed (status ${result.status})`);
  }
};

/** The lozenge next to the section title. Red only when the work item blocks a release. */
export const statusLozenge = (
  status: VerificationStatus,
  blocking: boolean,
): { label: string; type: 'success' | 'moved' | 'removed' } => {
  if (blocking) return { label: 'Blocks release', type: 'removed' };
  if (status === 'VERIFIED') return { label: 'Verified', type: 'success' };
  return { label: status === 'STALE' ? 'Stale' : 'Unverified', type: 'moved' };
};
