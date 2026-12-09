/**
 * What the release check decides, as a pure function of what it found.
 *
 *   - A requirement or risk control that blocks a release cannot move on.
 *   - A release work item (label sv-release) cannot move on while its project
 *     has blockers, and also not when the check itself could not run: a
 *     release must not slip through unchecked.
 *   - Any other work item passes, also when the check could not run: an
 *     early-warning tool must not stop all work in a project.
 */

export type Verdict = { result: true } | { result: false; errorMessage: string };

export interface ReleaseFindings {
  issueKey: string;
  projectKey: string;
  /** True or false when known; null when the labels could not be read. */
  isRelease: boolean | null;
  /** Set when this work item is a requirement or risk control that blocks a release. */
  selfBlocking: { reason: string | null } | null;
  /** Blockers of the project, when they were looked up. */
  blockers: { keys: string[]; total: number } | null;
  /** Why the check could not finish, in words fit for the person moving the work item. */
  failure: string | null;
}

const PASS: Verdict = { result: true };

export const decideTransition = (found: ReleaseFindings): Verdict => {
  if (found.failure !== null) {
    return found.isRelease === true
      ? {
          result: false,
          errorMessage: `Still Verified? could not check this release: ${found.failure}. Try again or ask your Jira admin.`,
        }
      : PASS;
  }
  if (found.selfBlocking) {
    return {
      result: false,
      errorMessage:
        `Still Verified?: ${found.issueKey} blocks a release. ${found.selfBlocking.reason ?? ''} `.replace(/\s+$/, ' ') +
        'Open Still Verified? on this work item to request re-verification or to accept the findings with a rationale.',
    };
  }
  if (found.isRelease !== true || !found.blockers || found.blockers.total === 0) return PASS;
  const listed = found.blockers.keys.join(', ');
  const more = found.blockers.total > found.blockers.keys.length ? ` and ${found.blockers.total - found.blockers.keys.length} more` : '';
  return {
    result: false,
    errorMessage:
      `Still Verified?: ${found.blockers.total === 1 ? '1 work item blocks' : `${found.blockers.total} work items block`} this release: ` +
      `${listed}${more}. See Release readiness in project ${found.projectKey}.`,
  };
};
