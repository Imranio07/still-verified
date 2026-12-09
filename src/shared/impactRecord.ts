import type { ItemView, ReadinessView } from './api';

/**
 * Change impact record: a plain-text summary of the verification state of a
 * project, for pasting into a change record or release note. Pure function.
 */

const STATUS_TEXT = { VERIFIED: 'Verified', STALE: 'Stale', UNVERIFIED: 'Unverified' } as const;
const ROLE_TEXT = { REQ: 'Requirement', RC: 'Risk control' } as const;

const short = (commitSha: string): string => commitSha.slice(0, 7);
const day = (at: number): string => new Date(at).toISOString().slice(0, 16).replace('T', ' ');

const itemLines = (item: ItemView): string[] => {
  const lines = [
    `### ${item.key} ${item.summary}`,
    `- Type: ${ROLE_TEXT[item.role]}, safety class ${item.safetyClass}`,
    `- Status: ${STATUS_TEXT[item.status]}${item.blocking ? ' (blocks release)' : ''}`,
  ];
  for (const finding of item.findings) {
    const affects = finding.testCaseKeys.length > 0 ? ` Affects ${finding.testCaseKeys.length === 1 ? 'test' : 'tests'}: ${finding.testCaseKeys.join(', ')}.` : '';
    const note = finding.note ? ` ${finding.note}` : '';
    lines.push(`- ${finding.ruleName} [${finding.waiver ? 'accepted' : finding.severity}]: ${finding.explanation}${affects}${note}`);
    for (const commit of finding.commits) {
      const paths = commit.paths.length > 0 ? ` (${commit.paths.join(', ')})` : '';
      lines.push(`  - Commit ${short(commit.commitSha)} by ${commit.author}, ${day(commit.committedAt)} UTC: ${commit.subject}${paths}`);
    }
    if (finding.waiver) {
      lines.push(`  - Accepted ${day(finding.waiver.acceptedAt)} UTC by account ${finding.waiver.acceptedBy}: ${finding.waiver.rationale}`);
    }
  }
  for (const testCase of item.testCases) {
    const run = testCase.latest
      ? `${testCase.latest.result} on ${short(testCase.latest.commitSha)}, ${day(testCase.latest.executedAt)} UTC, run ${testCase.latest.runId}`
      : 'no run recorded';
    lines.push(`- Test case ${testCase.key} ${testCase.summary}: ${run}`);
  }
  return lines;
};

export const buildImpactRecord = (view: ReadinessView, generatedAt: number): string => {
  const count = (status: ItemView['status']): number => view.items.filter((item) => item.status === status).length;
  const blockers = view.items.filter((item) => item.blocking);
  const affected = view.items.filter((item) => item.status !== 'VERIFIED' || item.findings.length > 0);
  const lines = [
    `# Change impact record: ${view.projectKey}`,
    '',
    `Generated ${day(generatedAt)} UTC by Still Verified?, an early-warning layer for verification evidence.`,
    'This record supports a review. It is not a statement of compliance.',
    '',
    '## Summary',
    `- Tracked requirements and risk controls: ${view.items.length}${view.truncated ? ` of ${view.totalItems}` : ''}`,
    `- Verified: ${count('VERIFIED')}`,
    `- Stale: ${count('STALE')}`,
    `- Unverified: ${count('UNVERIFIED')}`,
    `- Blocking a release: ${blockers.length}`,
    '',
    '## Work items that need attention',
  ];
  if (affected.length === 0) lines.push('None. Every tracked work item has current test evidence.');
  for (const item of affected) lines.push('', ...itemLines(item));

  if (view.untracedCommits.length > 0) {
    lines.push('', '## Untraced changes (whole site)');
    for (const commit of view.untracedCommits) {
      lines.push(`- Commit ${short(commit.commitSha)} in ${commit.repo} by ${commit.author}, ${day(commit.committedAt)} UTC: ${commit.subject}`);
    }
  }
  return lines.join('\n');
};
