import React, { useCallback, useEffect, useMemo, useState } from 'react';
import ForgeReconciler, {
  Box,
  Button,
  Code,
  DynamicTable,
  EmptyState,
  Frame,
  Heading,
  Inline,
  Label,
  Lozenge,
  Modal,
  ModalBody,
  ModalFooter,
  ModalHeader,
  ModalTitle,
  ModalTransition,
  SectionMessage,
  Select,
  Stack,
  Text,
  TextArea,
  xcss,
} from '@forge/react';
import { events } from '@forge/bridge';
import type { ItemView, ReadinessView, StatusName } from '../shared/api';
import { EXPORT_READY_EVENT, EXPORT_RECORD_EVENT } from '../shared/exportEvents';
import { buildImpactRecord } from '../shared/impactRecord';
import { clip, groupBlockers } from '../shared/present';
import type { BlockerLine } from '../shared/present';
import {
  BlocksReleaseLozenge,
  CommitCard,
  ErrorState,
  IssueLink,
  loadInto,
  LoadingState,
  NotReadyState,
  plural,
  RunSummary,
  shortSha,
  StatusLozenge,
} from './ui';
import type { Load } from './ui';

/**
 * Project page "Release readiness": every requirement and risk control of the
 * project with its test cases, latest evidence and status. Jira shows the page
 * title, so the content starts with the summary.
 */

type StatusFilter = 'ALL' | StatusName | 'BLOCKING';
type RoleFilter = 'ALL' | 'REQ' | 'RC';
interface Option<T> {
  label: string;
  value: T;
}

const STATUS_OPTIONS: Array<Option<StatusFilter>> = [
  { label: 'All statuses', value: 'ALL' },
  { label: 'Blocking a release', value: 'BLOCKING' },
  { label: 'Stale', value: 'STALE' },
  { label: 'Unverified', value: 'UNVERIFIED' },
  { label: 'Verified', value: 'VERIFIED' },
];
const ROLE_OPTIONS: Array<Option<RoleFilter>> = [
  { label: 'Requirements and risk controls', value: 'ALL' },
  { label: 'Requirements', value: 'REQ' },
  { label: 'Risk controls', value: 'RC' },
];
const ROLE_NAMES = { REQ: 'Requirement', RC: 'Risk control' } as const;
const STATUS_ORDER: Record<StatusName, number> = { UNVERIFIED: 0, STALE: 1, VERIFIED: 2 };
const BLOCKER_LIMIT = 5;
const ROWS_PER_PAGE = 25;

const tileStyle = xcss({
  padding: 'space.200',
  borderColor: 'color.border',
  borderWidth: 'border.width',
  borderStyle: 'solid',
  borderRadius: 'radius.small',
  minWidth: '148px',
});

const Tile = ({ value, label, children }: { value: number; label: string; children: React.ReactNode }) => (
  <Box xcss={tileStyle}>
    <Stack space="space.075" alignInline="start">
      <Heading as="h3" size="large">
        {String(value)}
      </Heading>
      {children}
      <Text size="small" color="color.text.subtle">
        {label}
      </Text>
    </Stack>
  </Box>
);

/** Blocking items first, then the least verified, then by key. */
const byUrgency = (a: ItemView, b: ItemView): number =>
  Number(b.blocking) - Number(a.blocking) || STATUS_ORDER[a.status] - STATUS_ORDER[b.status];

const validCount = (item: ItemView): number => item.testCases.filter((testCase) => testCase.state === 'VALID').length;

const latestRun = (item: ItemView) =>
  item.testCases
    .map((testCase) => testCase.latest)
    .filter((run): run is NonNullable<typeof run> => run !== null)
    .sort((a, b) => b.executedAt - a.executedAt)[0] ?? null;

const Matrix = ({ items }: { items: ItemView[] }) => (
  <DynamicTable
    label="Requirements and risk controls with their verification status"
    rowsPerPage={ROWS_PER_PAGE}
    head={{
      cells: [
        { key: 'item', content: 'Work item' },
        { key: 'role', content: 'Type' },
        { key: 'status', content: 'Status' },
        { key: 'tests', content: 'Test cases' },
        { key: 'run', content: 'Latest run' },
        { key: 'reason', content: 'Why' },
      ],
    }}
    rows={items.map((item) => ({
      key: item.key,
      cells: [
        {
          key: 'item',
          content: (
            <Stack space="space.025">
              <IssueLink issueKey={item.key} />
              <Text size="small" maxLines={2}>
                {item.summary}
              </Text>
            </Stack>
          ),
        },
        {
          key: 'role',
          content: (
            <Stack space="space.025">
              <Text size="small">{ROLE_NAMES[item.role]}</Text>
              <Text size="small" color="color.text.subtle">
                Class {item.safetyClass}
              </Text>
            </Stack>
          ),
        },
        {
          key: 'status',
          content: (
            <Stack space="space.050" alignInline="start">
              <StatusLozenge status={item.status} />
              {item.blocking && <BlocksReleaseLozenge />}
              {!item.blocking && item.findings.some((finding) => finding.waiver !== null) && (
                <Lozenge appearance="new">Accepted</Lozenge>
              )}
            </Stack>
          ),
        },
        {
          key: 'tests',
          content:
            item.testCases.length === 0 ? (
              <Text size="small" color="color.text.subtle">
                None linked
              </Text>
            ) : (
              <Stack space="space.025">
                <Text size="small">
                  {validCount(item)} of {item.testCases.length} valid
                </Text>
                <Inline space="space.075" shouldWrap>
                  {item.testCases.map((testCase) => (
                    <IssueLink key={testCase.key} issueKey={testCase.key} />
                  ))}
                </Inline>
              </Stack>
            ),
        },
        { key: 'run', content: <RunSummary run={latestRun(item)} /> },
        {
          key: 'reason',
          content:
            item.headline === 'Current' ? (
              <Text size="small" color="color.text.subtle">
                Current
              </Text>
            ) : (
              <Text size="small" maxLines={2}>
                {item.headline}
              </Text>
            ),
        },
      ],
    }))}
    emptyView={<Text>No work item matches these filters.</Text>}
  />
);

/** Issue keys as links: "LAB-2", "LAB-2 and LAB-11", "LAB-2, LAB-5 and LAB-11". */
const KeyList = ({ keys }: { keys: readonly string[] }) => (
  <Inline space="space.050" alignBlock="center" shouldWrap>
    {keys.map((key, index) => (
      <Inline key={key} space="space.050" alignBlock="center">
        <IssueLink issueKey={key} />
        {index < keys.length - 2 && <Text>,</Text>}
        {index === keys.length - 2 && <Text>and</Text>}
      </Inline>
    ))}
  </Inline>
);

const BlockerRow = ({ line }: { line: BlockerLine }) =>
  line.kind === 'commit' ? (
    <Inline space="space.075" alignBlock="center" shouldWrap>
      <Text>Commit</Text>
      <Code>{shortSha(line.commit.commitSha)}</Code>
      {line.commit.subject !== '' && <Text>({clip(line.commit.subject)})</Text>}
      <Text>changed code covered by</Text>
      <KeyList keys={line.itemKeys} />
    </Inline>
  ) : (
    <Inline space="space.075" alignBlock="center" shouldWrap>
      <IssueLink issueKey={line.itemKey} />
      <Text>{line.text}</Text>
    </Inline>
  );

/** Sends the record to the export frame, also when the frame asks for it after loading. */
const useExportFrame = (record: { text: string; fileName: string } | null): void => {
  useEffect(() => {
    if (record === null) return undefined;
    void events.emit(EXPORT_RECORD_EVENT, record);
    const subscription = events.on(EXPORT_READY_EVENT, () => {
      void events.emit(EXPORT_RECORD_EVENT, record);
    });
    return () => {
      void subscription.then((active) => active.unsubscribe());
    };
  }, [record]);
};

const recordFileName = (projectKey: string, at: number): string =>
  `change-impact-${projectKey}-${new Date(at).toISOString().slice(0, 10)}.md`;

const App = () => {
  const [view, setView] = useState<Load<ReadinessView>>({ status: 'loading' });
  const [statusFilter, setStatusFilter] = useState<Option<StatusFilter>>(STATUS_OPTIONS[0] as Option<StatusFilter>);
  const [roleFilter, setRoleFilter] = useState<Option<RoleFilter>>(ROLE_OPTIONS[0] as Option<RoleFilter>);
  const [record, setRecord] = useState<{ text: string; fileName: string } | null>(null);
  const reload = useCallback(() => loadInto<ReadinessView>('getReadiness', setView), []);
  useExportFrame(record);

  useEffect(() => {
    void reload();
  }, [reload]);

  const items = view.status === 'ready' ? view.data.items : [];
  const sorted = useMemo(() => [...items].sort(byUrgency), [items]);
  const filtered = useMemo(
    () =>
      sorted.filter((item) => {
        if (roleFilter.value !== 'ALL' && item.role !== roleFilter.value) return false;
        if (statusFilter.value === 'ALL') return true;
        if (statusFilter.value === 'BLOCKING') return item.blocking;
        return item.status === statusFilter.value;
      }),
    [sorted, statusFilter, roleFilter],
  );

  if (view.status === 'loading') return <LoadingState label="Checking verification evidence for this project" />;
  if (view.status === 'error') {
    return (
      <ErrorState
        title="Release readiness could not be loaded"
        message={view.message}
        forbidden={view.forbidden}
        onRetry={() => void reload()}
      />
    );
  }
  const { data } = view;
  if (!data.schemaReady) return <NotReadyState onRetry={() => void reload()} />;

  if (data.items.length === 0) {
    return (
      <EmptyState
        header="Nothing is tracked in this project yet"
        description="Still Verified? follows work items that are mapped as requirements, risk controls and test cases. A Jira administrator can choose the work types, or load the LabAlert demo project, in Jira settings under Apps, Still Verified?."
        primaryAction={<Button onClick={() => void reload()}>Check again</Button>}
      />
    );
  }

  const count = (status: StatusName): number => data.items.filter((item) => item.status === status).length;
  const blockers = sorted.filter((item) => item.blocking);
  const blockerLines = groupBlockers(sorted);

  return (
    <Stack space="space.300">
      <Inline space="space.200" shouldWrap>
        <Tile value={count('VERIFIED')} label="evidence is current">
          <StatusLozenge status="VERIFIED" muted={count('VERIFIED') === 0} />
        </Tile>
        <Tile value={count('STALE')} label="changed after the last test">
          <StatusLozenge status="STALE" muted={count('STALE') === 0} />
        </Tile>
        <Tile value={count('UNVERIFIED')} label="no valid test evidence">
          <StatusLozenge status="UNVERIFIED" muted={count('UNVERIFIED') === 0} />
        </Tile>
        <Tile value={blockers.length} label="must be resolved or accepted">
          <Lozenge appearance={blockers.length > 0 ? 'removed' : 'default'} isBold={blockers.length > 0}>
            Blocks release
          </Lozenge>
        </Tile>
      </Inline>

      {blockers.length > 0 ? (
        <SectionMessage
          appearance="warning"
          title={`${plural(blockers.length, 'work item blocks', 'work items block')} a release`}
        >
          <Stack space="space.100">
            {blockerLines.slice(0, BLOCKER_LIMIT).map((line) => (
              <BlockerRow key={line.kind === 'commit' ? `${line.commit.repo}@${line.commit.commitSha}` : line.itemKey} line={line} />
            ))}
            {blockerLines.length > BLOCKER_LIMIT && (
              <Text size="small">
                and {plural(blockerLines.length - BLOCKER_LIMIT, 'more cause')}. Choose "Blocking a release" in the filter
                below to see every blocked work item.
              </Text>
            )}
            <Text size="small">
              Open a work item to request re-verification or to accept a finding with a rationale.
            </Text>
          </Stack>
        </SectionMessage>
      ) : (
        <SectionMessage appearance="success" title="Nothing blocks a release">
          <Text>
            {count('VERIFIED') === data.items.length
              ? `All ${plural(data.items.length, 'tracked work item')} in ${data.projectKey} have current test evidence.`
              : 'Some work items are not verified, but none of them blocks at the safety class of this project.'}
          </Text>
        </SectionMessage>
      )}

      {data.truncated && (
        <SectionMessage appearance="information" title="Showing part of the project">
          <Text>
            This page shows the first {data.items.length} of {data.totalItems} tracked work items.
          </Text>
        </SectionMessage>
      )}

      <Stack space="space.150">
        <Inline space="space.200" alignBlock="end" shouldWrap>
          <Stack space="space.050">
            <Label labelFor="status-filter">Status</Label>
            <Select
              inputId="status-filter"
              options={STATUS_OPTIONS}
              value={statusFilter}
              isSearchable={false}
              onChange={(option) => setStatusFilter(option as Option<StatusFilter>)}
            />
          </Stack>
          <Stack space="space.050">
            <Label labelFor="role-filter">Type</Label>
            <Select
              inputId="role-filter"
              options={ROLE_OPTIONS}
              value={roleFilter}
              isSearchable={false}
              onChange={(option) => setRoleFilter(option as Option<RoleFilter>)}
            />
          </Stack>
          <Button onClick={() => void reload()}>Refresh</Button>
          <Button
            onClick={() => {
              const now = Date.now();
              setRecord({ text: buildImpactRecord(data, now), fileName: recordFileName(data.projectKey, now) });
            }}
          >
            Export change impact record
          </Button>
        </Inline>
        <Matrix items={filtered} />
      </Stack>

      {data.untracedCommits.length > 0 && (
        <Stack space="space.150">
          <Stack space="space.050">
            <Heading as="h3" size="small">
              Untraced changes
            </Heading>
            <Text size="small" color="color.text.subtle">
              {plural(data.untracedCommits.length, 'commit references', 'commits reference')} no requirement, risk
              control or change request. They are listed for the whole site because a commit without a work item key
              cannot be assigned to a project.
            </Text>
          </Stack>
          {data.untracedCommits.map((commit) => (
            <CommitCard key={`${commit.repo}@${commit.commitSha}`} commit={commit} maxPaths={5} />
          ))}
        </Stack>
      )}

      <Text size="small" color="color.text.subtle">
        Still Verified? is an early-warning layer. It shows when test evidence is out of date and does not replace your
        quality management system.
      </Text>

      <ModalTransition>
        {record !== null && (
          <Modal onClose={() => setRecord(null)} width="large">
            <ModalHeader>
              <ModalTitle>Change impact record for {data.projectKey}</ModalTitle>
            </ModalHeader>
            <ModalBody>
              <Stack space="space.100">
                <Text>
                  What needs attention, with the commits, test runs and accepted findings behind it, as Markdown for a
                  change record or release note.
                </Text>
                <Label labelFor="impact-record">Record</Label>
                <TextArea id="impact-record" name="impact-record" value={record.text} isReadOnly minimumRows={16} isMonospaced />
                <Frame resource="export-frame" />
              </Stack>
            </ModalBody>
            <ModalFooter>
              <Button appearance="primary" onClick={() => setRecord(null)}>
                Close
              </Button>
            </ModalFooter>
          </Modal>
        )}
      </ModalTransition>
    </Stack>
  );
};

ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
