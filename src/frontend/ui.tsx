import React from 'react';
import { Badge, Box, Button, Code, Inline, Link, Lozenge, SectionMessage, Spinner, Stack, Text, Tooltip, xcss } from '@forge/react';
import { invoke } from '@forge/bridge';
import type { CommitView, PairStateName, ResolverResult, RunView, StatusName } from '../shared/api';

/** Building blocks shared by the three screens, so status, time and numbers look the same everywhere. */

/**
 * Typed resolver call. Without the rate-limit metadata option the bridge
 * returns the resolver result itself, which is what every call here uses.
 */
export const call = async <T,>(functionKey: string, payload?: Record<string, unknown>): Promise<ResolverResult<T>> =>
  (await invoke(functionKey, payload)) as unknown as ResolverResult<T>;

export type Load<T> =
  | { status: 'loading' }
  | { status: 'error'; message: string; forbidden: boolean }
  | { status: 'ready'; data: T };

export const loadInto = async <T,>(functionKey: string, set: (state: Load<T>) => void): Promise<void> => {
  try {
    const result = await call<T>(functionKey);
    if (result.ok) set({ status: 'ready', data: result.data });
    else set({ status: 'error', message: result.message, forbidden: result.code === 'forbidden' });
  } catch (error) {
    // Also reached while Jira shows the one-time "Allow access" prompt.
    set({ status: 'error', message: error instanceof Error ? error.message : String(error), forbidden: false });
  }
};

/** "1 commit", "2 commits", "1 work item is", "3 work items are". */
export const plural = (count: number, singular: string, pluralForm = `${singular}s`): string =>
  `${count} ${count === 1 ? singular : pluralForm}`;

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const two = (value: number): string => String(value).padStart(2, '0');

/** "8 Dec 2026, 20:34" in the viewer's time zone. The month is a word, so day and month cannot be confused. */
export const formatDateTime = (at: number): string => {
  const date = new Date(at);
  return `${date.getDate()} ${MONTHS[date.getMonth()]} ${date.getFullYear()}, ${two(date.getHours())}:${two(date.getMinutes())}`;
};

export const relativeTime = (at: number, now: number = Date.now()): string => {
  const seconds = Math.round((now - at) / 1000);
  if (seconds < 45) return 'just now';
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${plural(minutes, 'minute')} ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${plural(hours, 'hour')} ago`;
  const days = Math.round(hours / 24);
  if (days < 30) return `${plural(days, 'day')} ago`;
  return formatDateTime(at);
};

/** Relative time with the exact date and time in a tooltip. */
export const When = ({ at }: { at: number }) => (
  <Tooltip content={formatDateTime(at)}>
    <Text as="span" size="small" color="color.text.subtle">
      {relativeTime(at)}
    </Text>
  </Tooltip>
);

export const shortSha = (commitSha: string): string => commitSha.slice(0, 7);

/*
 * Colour rules, the same on every screen:
 *   green  - verified, current evidence;
 *   yellow - needs attention but does not block a release;
 *   red    - blocks a release, and nothing else;
 *   grey   - nothing to report, including every zero count.
 */

const STATUS_LOOK: Record<StatusName, { label: string; appearance: 'success' | 'moved' }> = {
  VERIFIED: { label: 'Verified', appearance: 'success' },
  STALE: { label: 'Stale', appearance: 'moved' },
  UNVERIFIED: { label: 'Unverified', appearance: 'moved' },
};

export const statusLabel = (status: StatusName): string => STATUS_LOOK[status].label;

/** `muted` shows the lozenge in grey, for a zero count next to it. */
export const StatusLozenge = ({ status, isBold = false, muted = false }: { status: StatusName; isBold?: boolean; muted?: boolean }) => (
  <Lozenge appearance={muted ? 'default' : STATUS_LOOK[status].appearance} isBold={isBold}>
    {STATUS_LOOK[status].label}
  </Lozenge>
);

export const BlocksReleaseLozenge = () => (
  <Lozenge appearance="removed" isBold>
    Blocks release
  </Lozenge>
);

const PAIR_LOOK: Record<PairStateName, { label: string; appearance: 'success' | 'moved' | 'default' }> = {
  VALID: { label: 'Valid', appearance: 'success' },
  STALE: { label: 'Stale', appearance: 'moved' },
  FAILED: { label: 'Failed', appearance: 'moved' },
  NO_RUN: { label: 'No run', appearance: 'default' },
};

export const PairLozenge = ({ state }: { state: PairStateName }) => (
  <Lozenge appearance={PAIR_LOOK[state].appearance}>{PAIR_LOOK[state].label}</Lozenge>
);

export const IssueLink = ({ issueKey }: { issueKey: string }) => <Link href={`/browse/${issueKey}`}>{issueKey}</Link>;

/** What a count means. A zero is always grey. */
export type CountTone = 'neutral' | 'good' | 'attention' | 'blocking';

const BADGE_FOR_TONE: Record<CountTone, 'default' | 'success' | 'warning' | 'important'> = {
  neutral: 'default',
  good: 'success',
  attention: 'warning',
  blocking: 'important',
};

/** A number with its label, for example "14 verified". */
export const Count = ({ value, label, tone = 'neutral' }: { value: number; label: string; tone?: CountTone }) => (
  <Inline space="space.075" alignBlock="center">
    <Badge appearance={value === 0 ? 'default' : BADGE_FOR_TONE[tone]}>{value}</Badge>
    <Text size="small">{label}</Text>
  </Inline>
);

/** "Affects tests: LAB-17, LAB-18" with links. */
export const AffectsTests = ({ keys }: { keys: readonly string[] }) =>
  keys.length === 0 ? null : (
    <Inline space="space.075" alignBlock="center" shouldWrap>
      <Text size="small" color="color.text.subtle">
        {keys.length === 1 ? 'Affects test:' : 'Affects tests:'}
      </Text>
      {keys.map((key) => (
        <IssueLink key={key} issueKey={key} />
      ))}
    </Inline>
  );

const cardStyle = xcss({
  padding: 'space.150',
  backgroundColor: 'color.background.neutral',
  borderRadius: 'radius.small',
});

/** One commit: hash, subject, who and when, and the files that matter. */
export const CommitCard = ({ commit, maxPaths = 3 }: { commit: CommitView; maxPaths?: number }) => (
  <Box xcss={cardStyle}>
    <Stack space="space.075">
      <Inline space="space.100" alignBlock="center" shouldWrap>
        <Code>{shortSha(commit.commitSha)}</Code>
        <Text weight="medium">{commit.subject === '' ? 'Commit without a message' : commit.subject}</Text>
      </Inline>
      <Inline space="space.075" alignBlock="center" shouldWrap>
        <Text size="small" color="color.text.subtle">
          {commit.author} in {commit.repo}
        </Text>
        <When at={commit.committedAt} />
      </Inline>
      {commit.paths.length > 0 && (
        <Inline space="space.075" alignBlock="center" shouldWrap>
          {commit.paths.slice(0, maxPaths).map((path) => (
            <Code key={path}>{path}</Code>
          ))}
          {commit.totalPaths > maxPaths && (
            <Text size="small" color="color.text.subtle">
              and {plural(commit.totalPaths - maxPaths, 'more file')}
            </Text>
          )}
        </Inline>
      )}
    </Stack>
  </Box>
);

/** "passed on 4f2a9c1, 2 days ago" or "No run recorded". */
export const RunSummary = ({ run }: { run: RunView | null }) =>
  run === null ? (
    <Text size="small" color="color.text.subtle">
      No run recorded
    </Text>
  ) : (
    <Inline space="space.075" alignBlock="center" shouldWrap>
      <Text size="small">{run.result === 'passed' ? 'Passed' : run.result === 'failed' ? 'Failed' : 'Skipped'} on</Text>
      <Code>{shortSha(run.commitSha)}</Code>
      <When at={run.executedAt} />
    </Inline>
  );

export const LoadingState = ({ label }: { label: string }) => (
  <Inline space="space.100" alignBlock="center">
    <Spinner size="medium" label={label} />
    <Text color="color.text.subtle">{label}</Text>
  </Inline>
);

export const ErrorState = ({
  title,
  message,
  forbidden,
  onRetry,
}: {
  title: string;
  message: string;
  forbidden: boolean;
  onRetry: () => void;
}) => (
  <SectionMessage appearance={forbidden ? 'warning' : 'error'} title={forbidden ? 'You do not have access' : title}>
    <Stack space="space.100" alignInline="start">
      <Text>{message}</Text>
      {!forbidden && (
        <Text>If Jira asked you to allow access, accept and try again. Otherwise the app may still be starting.</Text>
      )}
      {!forbidden && <Button onClick={onRetry}>Try again</Button>}
    </Stack>
  </SectionMessage>
);

export const NotReadyState = ({ onRetry }: { onRetry: () => void }) => (
  <SectionMessage appearance="information" title="Still Verified? is getting ready">
    <Stack space="space.100" alignInline="start">
      <Text>The app database is being prepared. This takes less than a minute after an installation or upgrade.</Text>
      <Button onClick={onRetry}>Check again</Button>
    </Stack>
  </SectionMessage>
);
