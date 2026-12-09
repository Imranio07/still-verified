import React, { useCallback, useEffect, useState } from 'react';
import ForgeReconciler, {
  Box,
  Button,
  Code,
  CodeBlock,
  DynamicTable,
  Heading,
  Inline,
  List,
  ListItem,
  LoadingButton,
  Lozenge,
  Modal,
  ModalBody,
  ModalFooter,
  ModalHeader,
  ModalTitle,
  ModalTransition,
  ProgressTracker,
  SectionMessage,
  Stack,
  Tab,
  TabList,
  TabPanel,
  Tabs,
  Text,
  Tooltip,
  User,
  xcss,
} from '@forge/react';
import { DEMO_STEPS } from '../shared/api';
import type { CreatedToken, DemoStep, DemoView, IngestionView, IngestOutcomeView } from '../shared/api';
import { GraphTab } from './graphTab';
import { RulesTab } from './rules';
import { call, Count, ErrorState, formatDateTime, IssueLink, loadInto, LoadingState, relativeTime, When } from './ui';
import type { Load } from './ui';

/**
 * Settings page (Jira settings > Apps > Still Verified?).
 * Tabs: the LabAlert demo, the CI ingestion endpoint with its token, and the rules.
 */

// ---------------------------------------------------------------------------
// Demo
// ---------------------------------------------------------------------------

type DemoAction = 'load' | 'change' | 'rerun' | 'reset';

const STEP_LABELS: Record<DemoStep, string> = {
  prepare: 'Project',
  items: 'Work items',
  links: 'Links',
  projection: 'Sync',
  history: 'Commits',
  evidence: 'Test runs',
  release: 'Release check',
};

const STEP_PROGRESS: Record<DemoStep, string> = {
  prepare: 'Creating the project, work types and link type',
  items: 'Creating requirements, risk controls and test cases',
  links: 'Linking test cases to what they verify',
  projection: 'Reading the new work items',
  history: 'Recording the commit history',
  evidence: 'Recording the test runs',
  release: 'Adding the release check to the project workflow',
};

const DemoTab = () => {
  const [view, setView] = useState<Load<DemoView>>({ status: 'loading' });
  const [busy, setBusy] = useState<DemoAction | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirmReset, setConfirmReset] = useState(false);
  const reload = useCallback(() => loadInto<DemoView>('getDemo', setView), []);

  useEffect(() => {
    void reload();
  }, [reload]);

  const act = async (action: DemoAction, functionKey: string, repeat: boolean) => {
    setBusy(action);
    setError(null);
    try {
      // Loading runs one step per call, so the page can show progress.
      for (let attempt = 0; attempt < DEMO_STEPS.length + 2; attempt += 1) {
        const result = await call<DemoView>(functionKey);
        if (!result.ok) {
          setError(result.message);
          return;
        }
        setView({ status: 'ready', data: result.data });
        if (!repeat || result.data.phase === 'ready') return;
      }
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setBusy(null);
      setConfirmReset(false);
    }
  };

  if (view.status === 'loading') return <LoadingState label="Loading the demo state" />;
  if (view.status === 'error') {
    return (
      <ErrorState
        title="The demo state could not be loaded"
        message={view.message}
        forbidden={view.forbidden}
        onRetry={() => void reload()}
      />
    );
  }
  const { data } = view;
  const nextStep = DEMO_STEPS.find((step) => !data.completedSteps.includes(step));

  const failure = error !== null && (
    <SectionMessage appearance="error" title="That did not work">
      <Text>{error}</Text>
    </SectionMessage>
  );

  if (data.phase !== 'ready') {
    const started = data.phase === 'loading';
    return (
      <Stack space="space.200" alignInline="start">
        <Text>
          LabAlert is a fictional product that flags critical laboratory results. The demo creates a Jira project with
          its requirements, risk controls and test cases and a recorded history of commits and test runs, so you can see
          Still Verified? at work in a few minutes.
        </Text>
        <Stack space="space.075">
          <Text weight="medium">Loading the demo creates:</Text>
          <List type="unordered">
            <ListItem>one company-managed project, LabAlert (demo)</ListItem>
            <ListItem>
              the work types Requirement, Risk Control, Test Case and Change Request and the link type Verifies, where
              they do not exist yet
            </ListItem>
            <ListItem>30 work items: 10 requirements, 4 risk controls, 15 test cases and 1 change request</ListItem>
          </List>
        </Stack>
        <Text size="small" color="color.text.subtle">
          All demo data is fictional. There is no patient data.
        </Text>

        {!data.schemaReady && (
          <SectionMessage appearance="information" title="Still Verified? is getting ready">
            <Text>The app database is being prepared. Wait a minute, then load the demo.</Text>
          </SectionMessage>
        )}

        {(started || busy === 'load') && (
          <Stack space="space.100">
            <ProgressTracker
              label="Demo loading progress"
              items={DEMO_STEPS.map((step) => ({
                id: step,
                label: STEP_LABELS[step],
                percentageComplete: data.completedSteps.includes(step) ? 100 : 0,
                status: data.completedSteps.includes(step) ? 'visited' : step === nextStep ? 'current' : 'unvisited',
              }))}
            />
            {busy === 'load' && nextStep !== undefined && (
              <Text size="small" color="color.text.subtle">
                {STEP_PROGRESS[nextStep]}
              </Text>
            )}
          </Stack>
        )}

        {failure}

        <LoadingButton
          appearance="primary"
          isLoading={busy === 'load'}
          isDisabled={!data.schemaReady}
          onClick={() => void act('load', 'demoContinue', true)}
        >
          {started ? 'Continue loading' : 'Load demo project'}
        </LoadingButton>
      </Stack>
    );
  }

  const counts = data.counts;
  return (
    <Stack space="space.300" alignInline="start">
      <Stack space="space.100" alignInline="start">
        <Inline space="space.100" alignBlock="center" shouldWrap>
          <Heading as="h3" size="small">
            {data.projectName ?? 'Demo project'}
          </Heading>
          <Lozenge appearance="success">Loaded</Lozenge>
        </Inline>
        {counts !== null && (
          <Inline space="space.200" alignBlock="center" shouldWrap>
            <Count value={counts.verified} label="verified" tone="good" />
            <Count value={counts.stale} label="stale" tone="attention" />
            <Count value={counts.unverified} label="unverified" tone="attention" />
            <Count value={counts.blocking} label="blocking a release" tone="blocking" />
          </Inline>
        )}
        {data.usesLabels && (
          <Text size="small" color="color.text.subtle">
            Custom work types could not be added on this site, so the demo work items are Tasks marked with labels.
          </Text>
        )}
      </Stack>

      {data.lastAction !== null && (
        <SectionMessage
          appearance={data.lastAction.kind === 'code-change' ? 'warning' : 'success'}
          title={data.lastAction.title ?? 'Done'}
        >
          <Stack space="space.050">
            <Text>{data.lastAction.detail}</Text>
            <When at={data.lastAction.at} />
          </Stack>
        </SectionMessage>
      )}
      {failure}

      <Stack space="space.200" alignInline="start">
        <Heading as="h3" size="small">
          Try the main scenario
        </Heading>
        <Stack space="space.100" alignInline="start">
          <Text>
            1. A developer changes the glucose unit converter after its tests have passed. Nothing in Jira would show
            that the evidence is now out of date.
          </Text>
          <LoadingButton
            isLoading={busy === 'change'}
            isDisabled={busy !== null}
            onClick={() => void act('change', 'demoSimulateChange', false)}
          >
            Simulate code change to unit converter
          </LoadingButton>
        </Stack>
        <Stack space="space.100" alignInline="start">
          <Text>
            2. See what Still Verified? found. Open the risk control: the Still Verified? section in the right column shows
            its status. For details and actions, open Still Verified? from the Apps button below the work item title. The
            project page Release readiness shows every blocker at once.
          </Text>
          <Inline space="space.150" alignBlock="center" shouldWrap>
            {data.keyRiskControl !== null && (
              <Inline space="space.050" alignBlock="center">
                <Text size="small">Risk control</Text>
                <IssueLink issueKey={data.keyRiskControl} />
              </Inline>
            )}
            {data.keyRequirement !== null && (
              <Inline space="space.050" alignBlock="center">
                <Text size="small">Requirement</Text>
                <IssueLink issueKey={data.keyRequirement} />
              </Inline>
            )}
            {data.projectKey !== null && (
              <Inline space="space.050" alignBlock="center">
                <Text size="small">Project</Text>
                <IssueLink issueKey={data.projectKey} />
              </Inline>
            )}
          </Inline>
        </Stack>
        {data.releaseKey !== null && (
          <Stack space="space.100" alignInline="start">
            <Text>
              3. Try to release. Move the release work item to Done: the workflow stops it while work items block a
              release, and says which ones.
            </Text>
            <Inline space="space.050" alignBlock="center">
              <Text size="small">Release</Text>
              <IssueLink issueKey={data.releaseKey} />
            </Inline>
            {data.releaseCheck !== null && !data.releaseCheck.connected && (
              <SectionMessage appearance="information" title="Add the release check by hand">
                <Stack space="space.075">
                  <Text>{data.releaseCheck.reason}</Text>
                  <Text>
                    In Jira settings, open Work items, Workflows, the workflow of project {data.projectKey ?? 'LabAlert'},
                    select the transition into Done, add the validator "Still Verified? release check" and update the
                    workflow.
                  </Text>
                </Stack>
              </SectionMessage>
            )}
          </Stack>
        )}
        <Stack space="space.100" alignInline="start">
          <Text>
            {data.releaseKey !== null ? '4.' : '3.'} The team runs the tests again on the new commit, and the evidence is
            current again. The release can move on.
          </Text>
          <LoadingButton
            isLoading={busy === 'rerun'}
            isDisabled={busy !== null}
            onClick={() => void act('rerun', 'demoSimulateRerun', false)}
          >
            Simulate test re-run
          </LoadingButton>
        </Stack>
      </Stack>

      <Stack space="space.100" alignInline="start">
        <Text size="small" color="color.text.subtle">
          Reset puts the demo back to its first state: original texts and history, nothing accepted or requested. Demo
          work items stay in Jira.
        </Text>
        <Button appearance="subtle" isDisabled={busy !== null} onClick={() => setConfirmReset(true)}>
          Reset demo
        </Button>
      </Stack>

      <ModalTransition>
        {confirmReset && (
          <Modal onClose={() => setConfirmReset(false)}>
            <ModalHeader>
              <ModalTitle>Reset the demo?</ModalTitle>
            </ModalHeader>
            <ModalBody>
              <Text>
                Simulated commits and test runs, accepted findings and re-verification records of the demo project are
                removed, and edited demo texts are restored. Work items you created yourself are not touched.
              </Text>
            </ModalBody>
            <ModalFooter>
              <Button appearance="subtle" isDisabled={busy !== null} onClick={() => setConfirmReset(false)}>
                Cancel
              </Button>
              <LoadingButton appearance="warning" isLoading={busy === 'reset'} onClick={() => void act('reset', 'demoReset', false)}>
                Reset demo
              </LoadingButton>
            </ModalFooter>
          </Modal>
        )}
      </ModalTransition>
    </Stack>
  );
};

// ---------------------------------------------------------------------------
// CI ingestion
// ---------------------------------------------------------------------------

type TokenDialog = 'replace' | 'revoke' | null;

const sampleCommand = (url: string): string =>
  [
    `curl -X POST "${url}" \\`,
    '  -H "Authorization: Bearer $SV_TOKEN" \\',
    '  -H "Content-Type: application/json" \\',
    "  -d '{",
    '    "type": "code-change",',
    '    "repo": "my-repo",',
    '    "commits": [{',
    '      "sha": "<full 40-character commit hash>",',
    '      "committedAt": "2026-12-08T10:15:00Z",',
    '      "author": "Dana Developer",',
    '      "message": "LAB-7 Fix unit conversion",',
    '      "paths": ["src/units/glucose.ts"]',
    '    }]',
    "  }'",
  ].join('\n');

const EVENT_NAMES: Record<string, string> = {
  'code-change': 'Code change',
  'test-result': 'Test result',
  invalid: 'Invalid request',
  'too-large': 'Request too large',
  'method-not-allowed': 'Wrong HTTP method',
  'unsupported-media-type': 'Wrong content type',
  'not-ready': 'App not ready',
};

const AcceptedOutcome = ({ outcome }: { outcome: IngestOutcomeView }) => (
  <Stack space="space.075">
    <Inline space="space.100" alignBlock="center" shouldWrap>
      <Text weight="medium">Last accepted</Text>
      <Lozenge appearance="success">{EVENT_NAMES[outcome.type] ?? outcome.type}</Lozenge>
      <When at={outcome.at} />
    </Inline>
    {outcome.stats === undefined ? (
      <Text size="small">{outcome.detail}</Text>
    ) : (
      <Inline space="space.200" alignBlock="center" shouldWrap>
        <Count
          value={outcome.stats.received}
          label={
            outcome.type === 'code-change'
              ? outcome.stats.received === 1
                ? 'commit received'
                : 'commits received'
              : outcome.stats.received === 1
                ? 'result received'
                : 'results received'
          }
        />
        <Count value={outcome.stats.verified} label="verified" tone="good" />
        <Count value={outcome.stats.stale} label="stale" tone="attention" />
        <Count
          value={outcome.stats.unverified}
          label="unverified"
          tone="attention"
        />
        {outcome.stats.unmatched > 0 && (
          <Count value={outcome.stats.unmatched} label={outcome.stats.unmatched === 1 ? 'result without a test case' : 'results without a test case'} />
        )}
        {outcome.stats.untraced > 0 && (
          <Count value={outcome.stats.untraced} label={outcome.stats.untraced === 1 ? 'untraced commit' : 'untraced commits'} tone="attention" />
        )}
      </Inline>
    )}
  </Stack>
);

const IngestionTab = () => {
  const [view, setView] = useState<Load<IngestionView>>({ status: 'loading' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [dialog, setDialog] = useState<TokenDialog>(null);
  const [created, setCreated] = useState<CreatedToken | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const reload = useCallback(() => loadInto<IngestionView>('getIngestion', setView), []);

  useEffect(() => {
    void reload();
  }, [reload]);

  const run = async (action: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setBusy(false);
      setDialog(null);
    }
  };

  const createToken = () =>
    run(async () => {
      const result = await call<CreatedToken>('createIngestToken');
      if (!result.ok) throw new Error(result.message);
      setCreated(result.data);
      await reload();
    });

  const revokeToken = () =>
    run(async () => {
      const result = await call<{ revoked: true }>('revokeIngestToken');
      if (!result.ok) throw new Error(result.message);
      setCreated(null);
      await reload();
    });

  const dismiss = () =>
    run(async () => {
      const result = await call<{ dismissed: true }>('dismissRejected');
      if (!result.ok) throw new Error(result.message);
      await reload();
    });

  const removeRepository = (repo: string) =>
    run(async () => {
      setNotice(null);
      const result = await call<{ repo: string; reevaluated: number }>('removeRepository', { repo });
      setRemoving(null);
      if (!result.ok) throw new Error(result.message);
      setNotice(
        `The data of ${result.data.repo} was removed and ${
          result.data.reevaluated === 1 ? '1 work item was' : `${result.data.reevaluated} work items were`
        } evaluated again.`,
      );
      await reload();
    });

  if (view.status === 'loading') return <LoadingState label="Loading the ingestion settings" />;
  if (view.status === 'error') {
    return (
      <ErrorState
        title="The ingestion settings could not be loaded"
        message={view.message}
        forbidden={view.forbidden}
        onRetry={() => void reload()}
      />
    );
  }

  const { data } = view;
  const rejectedIsLatest =
    data.lastRejected !== null && (data.lastAccepted === null || data.lastRejected.at > data.lastAccepted.at);

  return (
    <Stack space="space.300">
      {!data.schemaReady && (
        <SectionMessage appearance="information" title="Still Verified? is getting ready">
          <Stack space="space.100" alignInline="start">
            <Text>
              The app database is being prepared. This takes less than a minute after an installation or upgrade. Until
              then incoming events are answered with status 503 and can be sent again.
            </Text>
            <Button isDisabled={busy} onClick={() => void reload()}>
              Check again
            </Button>
          </Stack>
        </SectionMessage>
      )}

      <Stack space="space.150">
        <Stack space="space.050">
          <Heading as="h3" size="small">
            Endpoint and token
          </Heading>
          <Text>
            Your CI system reports commits and test results to this endpoint. Every request carries the ingestion token
            in the Authorization header.
          </Text>
        </Stack>
        <CodeBlock language="text" text={data.webTriggerUrl} />

        {created !== null && (
          <SectionMessage appearance="success" title="Copy the token now">
            <Stack space="space.100" alignInline="start">
              <Text>
                This is the only time the token is shown: the app keeps only a hash of it. Store it as a secret in your CI
                system, for example as SV_TOKEN.
              </Text>
              <CodeBlock language="text" text={created.token} />
              <Button onClick={() => setCreated(null)}>Done, I stored the token</Button>
            </Stack>
          </SectionMessage>
        )}

        {data.token === null ? (
          <Stack space="space.100" alignInline="start">
            {created === null && (
              <Text color="color.text.subtle">
                There is no token yet, so ingestion is closed: requests without a valid token are rejected.
              </Text>
            )}
            <LoadingButton appearance="primary" isLoading={busy} onClick={() => void createToken()}>
              Create token
            </LoadingButton>
          </Stack>
        ) : (
          <Stack space="space.100" alignInline="start">
            {/* One sentence in one Text, so "by" sits on the same line as the rest. */}
            <Inline space="space.100" alignBlock="center" shouldWrap>
              <Lozenge appearance="success">Active</Lozenge>
              <Tooltip content={formatDateTime(data.token.createdAt)}>
                <Text>{`Token ending in ${data.token.hint}, created ${relativeTime(data.token.createdAt)} by`}</Text>
              </Tooltip>
              <User accountId={data.token.createdBy} />
            </Inline>
            <Inline space="space.100" alignBlock="center">
              <Button isDisabled={busy} onClick={() => setDialog('replace')}>
                Replace token
              </Button>
              <Button appearance="danger" isDisabled={busy} onClick={() => setDialog('revoke')}>
                Revoke token
              </Button>
            </Inline>
          </Stack>
        )}

        {error !== null && (
          <SectionMessage appearance="error" title="That did not work">
            <Text>{error} Nothing was changed.</Text>
          </SectionMessage>
        )}
        {notice !== null && (
          <SectionMessage appearance="success" title="Repository data removed">
            <Text>{notice}</Text>
          </SectionMessage>
        )}
      </Stack>

      <Stack space="space.150">
        <Inline space="space.200" alignBlock="center" spread="space-between">
          <Heading as="h3" size="small">
            Ingestion status
          </Heading>
          <Button appearance="subtle" isDisabled={busy} onClick={() => void reload()}>
            Refresh
          </Button>
        </Inline>

        {data.lastAccepted === null && data.lastRejected === null && (
          <Text color="color.text.subtle">
            {data.token === null
              ? 'No CI event has been received yet. Create a token, then send the test event below.'
              : 'No CI event has been received yet. Send the test event below.'}
          </Text>
        )}
        {data.lastRejected !== null && rejectedIsLatest && (
          <SectionMessage appearance="warning" title={`The latest event was rejected: ${EVENT_NAMES[data.lastRejected.type] ?? data.lastRejected.type}`}>
            <Stack space="space.075">
              <Text>{data.lastRejected.detail}</Text>
              <Inline space="space.100" alignBlock="center">
                <When at={data.lastRejected.at} />
                <Text size="small" color="color.text.subtle">
                  Fix the request and send it again. Sending an event twice is safe.
                </Text>
              </Inline>
              <Button appearance="subtle" spacing="compact" isDisabled={busy} onClick={() => void dismiss()}>
                Dismiss
              </Button>
            </Stack>
          </SectionMessage>
        )}
        {data.lastAccepted !== null && <AcceptedOutcome outcome={data.lastAccepted} />}
        {data.lastRejected !== null && !rejectedIsLatest && (
          <Stack space="space.050">
            <Inline space="space.100" alignBlock="center" shouldWrap>
              <Text weight="medium">Last rejected</Text>
              <Lozenge appearance="moved">{EVENT_NAMES[data.lastRejected.type] ?? data.lastRejected.type}</Lozenge>
              <When at={data.lastRejected.at} />
              <Button appearance="subtle" spacing="compact" isDisabled={busy} onClick={() => void dismiss()}>
                Dismiss
              </Button>
            </Inline>
            <Text size="small">{data.lastRejected.detail}</Text>
          </Stack>
        )}

        {data.counts !== null && (
          <Stack space="space.075">
            <Text weight="medium">In the ledger</Text>
            <Inline space="space.200" alignBlock="center" shouldWrap>
              <Count value={data.counts.requirements} label={data.counts.requirements === 1 ? 'requirement' : 'requirements'} />
              <Count value={data.counts.riskControls} label={data.counts.riskControls === 1 ? 'risk control' : 'risk controls'} />
              <Count value={data.counts.testCases} label={data.counts.testCases === 1 ? 'test case' : 'test cases'} />
              <Count value={data.counts.changeRequests} label={data.counts.changeRequests === 1 ? 'change request' : 'change requests'} />
              <Count value={data.counts.commits} label={data.counts.commits === 1 ? 'commit' : 'commits'} />
              <Count value={data.counts.testRuns} label={data.counts.testRuns === 1 ? 'recorded test run' : 'recorded test runs'} />
              <Count
                value={data.counts.openFindings}
                label={data.counts.openFindings === 1 ? 'open finding' : 'open findings'}
                tone="attention"
              />
              <Count value={data.counts.blockingFindings} label="blocking" tone="blocking" />
            </Inline>
          </Stack>
        )}

        {data.repositories.length > 0 && (
          <Stack space="space.075">
            <Text weight="medium">Repositories</Text>
            <DynamicTable
              label="Repositories that sent data"
              head={{
                cells: [
                  { key: 'repo', content: 'Repository' },
                  { key: 'commits', content: 'Commits' },
                  { key: 'runs', content: 'Test runs' },
                  { key: 'last', content: 'Latest commit' },
                  { key: 'action', content: '' },
                ],
              }}
              rows={data.repositories.map((repository) => ({
                key: repository.repo,
                cells: [
                  { key: 'repo', content: <Code>{repository.repo}</Code> },
                  { key: 'commits', content: <Text>{String(repository.commits)}</Text> },
                  { key: 'runs', content: <Text>{String(repository.testRuns)}</Text> },
                  {
                    key: 'last',
                    content:
                      repository.lastCommitAt === null ? (
                        <Text color="color.text.subtle">None</Text>
                      ) : (
                        <When at={repository.lastCommitAt} />
                      ),
                  },
                  {
                    key: 'action',
                    content: (
                      <Button appearance="subtle" spacing="compact" isDisabled={busy} onClick={() => setRemoving(repository.repo)}>
                        Remove data
                      </Button>
                    ),
                  },
                ],
              }))}
            />
          </Stack>
        )}
      </Stack>

      <Stack space="space.150">
        <Stack space="space.050">
          <Heading as="h3" size="small">
            Send a test event
          </Heading>
          <Text>
            Put a real commit hash in the command and run it with the token in SV_TOKEN. The endpoint answers 202 with
            status "accepted". Ready-made Bitbucket Pipelines and GitHub Actions examples are in the examples/ci folder of
            the repository.
          </Text>
        </Stack>
        <CodeBlock language="shell" text={sampleCommand(data.webTriggerUrl)} />
      </Stack>

      <ModalTransition>
        {dialog === 'replace' && (
          <Modal onClose={() => setDialog(null)}>
            <ModalHeader>
              <ModalTitle>Replace the token?</ModalTitle>
            </ModalHeader>
            <ModalBody>
              <Text>
                The current token stops working immediately. CI jobs that still use it are rejected until you update
                their secret with the new token.
              </Text>
            </ModalBody>
            <ModalFooter>
              <Button appearance="subtle" isDisabled={busy} onClick={() => setDialog(null)}>
                Cancel
              </Button>
              <LoadingButton appearance="warning" isLoading={busy} onClick={() => void createToken()}>
                Replace token
              </LoadingButton>
            </ModalFooter>
          </Modal>
        )}
        {removing !== null && (
          <Modal onClose={() => setRemoving(null)}>
            <ModalHeader>
              <ModalTitle>Remove the data of {removing}?</ModalTitle>
            </ModalHeader>
            <ModalBody>
              <Stack space="space.100">
                <Text>
                  Every commit and test run received from this repository is removed, together with the findings and
                  acceptances that refer to its commits. Work items that used this data are evaluated again right away.
                </Text>
                <Text>Use this for data sent by mistake or by a test. It cannot be undone; the CI system can send the data again.</Text>
              </Stack>
            </ModalBody>
            <ModalFooter>
              <Button appearance="subtle" isDisabled={busy} onClick={() => setRemoving(null)}>
                Cancel
              </Button>
              <LoadingButton appearance="danger" isLoading={busy} onClick={() => void removeRepository(removing)}>
                Remove data
              </LoadingButton>
            </ModalFooter>
          </Modal>
        )}
        {dialog === 'revoke' && (
          <Modal onClose={() => setDialog(null)}>
            <ModalHeader>
              <ModalTitle>Revoke the token?</ModalTitle>
            </ModalHeader>
            <ModalBody>
              <Text>
                Ingestion is closed until you create a new token. Data that was already received stays in the ledger.
              </Text>
            </ModalBody>
            <ModalFooter>
              <Button appearance="subtle" isDisabled={busy} onClick={() => setDialog(null)}>
                Cancel
              </Button>
              <LoadingButton appearance="danger" isLoading={busy} onClick={() => void revokeToken()}>
                Revoke token
              </LoadingButton>
            </ModalFooter>
          </Modal>
        )}
      </ModalTransition>
    </Stack>
  );
};

// ---------------------------------------------------------------------------
// Page
// ---------------------------------------------------------------------------

/** Space between the tab list and the content, and full width for the content. */
const tabPanelStyle = xcss({ paddingBlockStart: 'space.300', width: '100%' });

const App = () => (
  <Stack space="space.300">
    <Text>
      An early-warning layer for verification evidence. It shows when a passed test no longer covers the current code or
      text. It supports your quality process and does not replace a validated quality management system.
    </Text>
    <Tabs id="still-verified-settings">
      <TabList>
        <Tab>Demo</Tab>
        <Tab>CI ingestion</Tab>
        <Tab>Rules</Tab>
        <Tab>Teamwork Graph</Tab>
      </TabList>
      <TabPanel>
        <Box xcss={tabPanelStyle}>
          <DemoTab />
        </Box>
      </TabPanel>
      <TabPanel>
        <Box xcss={tabPanelStyle}>
          <IngestionTab />
        </Box>
      </TabPanel>
      <TabPanel>
        <Box xcss={tabPanelStyle}>
          <RulesTab />
        </Box>
      </TabPanel>
      <TabPanel>
        <Box xcss={tabPanelStyle}>
          <GraphTab />
        </Box>
      </TabPanel>
    </Tabs>
  </Stack>
);

ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
