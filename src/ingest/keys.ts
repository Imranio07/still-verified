/** Jira work item keys such as LAB-21. Project part: 2 to 10 characters. */
const ISSUE_KEY_SOURCE = '[A-Z][A-Z0-9_]{1,9}-[1-9][0-9]{0,8}';
const ISSUE_KEY_FULL = new RegExp(`^${ISSUE_KEY_SOURCE}$`);
// Lookarounds keep "XLAB-21" and "LAB-21x" from matching as "LAB-21".
const ISSUE_KEY_GLOBAL = new RegExp(`(?<![A-Za-z0-9_])${ISSUE_KEY_SOURCE}(?![A-Za-z0-9_])`, 'g');

export const isIssueKey = (value: unknown): value is string => typeof value === 'string' && ISSUE_KEY_FULL.test(value);

/** Unique work item keys in order of first appearance. */
export const extractIssueKeys = (text: string): string[] => {
  const keys: string[] = [];
  for (const match of text.matchAll(ISSUE_KEY_GLOBAL)) {
    if (!keys.includes(match[0])) keys.push(match[0]);
  }
  return keys;
};
