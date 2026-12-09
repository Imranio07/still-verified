/**
 * Sent by the work item panel after an action changed the status, so the
 * Still Verified? section in the right column of the same page reloads.
 */
export const STATUS_CHANGED_EVENT = 'still-verified:status-changed';

export interface StatusChanged {
  issueKey: string;
}
