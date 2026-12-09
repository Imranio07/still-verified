import React, { useCallback, useEffect, useState } from 'react';
import ForgeReconciler, {
  Button,
  Code,
  DynamicTable,
  EmptyState,
  ErrorMessage,
  Heading,
  HelperMessage,
  Inline,
  Label,
  LoadingButton,
  Lozenge,
  Modal,
  ModalBody,
  ModalFooter,
  ModalHeader,
  ModalTitle,
  ModalTransition,
  SectionMessage,
  Stack,
  Text,
  TextArea,
  User,
} from '@forge/react';
import type { FindingView, ItemView, PanelView, ScopeRuleView } from '../shared/api';
import {
  AffectsTests,
  BlocksReleaseLozenge,
  call,
  CommitCard,
  ErrorState,
  IssueLink,
  loadInto,
  LoadingState,
  NotReadyState,
  PairLozenge,
  plural,
  RunSummary,
  StatusLozenge,
  When,
} from './ui';
import type { Load } from './ui';
import { GraphEvidence } from './graphEvidence';
import { events, rovo } from '@forge/bridge';
import { STATUS_CHANGED_EVENT } from '../shared/statusEvents';
import type { StatusChanged } from '../shared/statusEvents';

const AGENT = { key: 'verification-impact-analyst', name: 'Verification Impact Analyst' } as const;

/** Whether Rovo is available on this site. False while unknown, so nothing flickers in. */
const useRovoEnabled = (): boolean => {
  const [enabled, setEnabled] = useState(false);
  useEffect(() => {
    rovo
      .isEnabled()
      .then(setEnabled)
      .catch(() => setEnabled(false));
  }, []);
  return enabled;
};

/** Opens Rovo Chat with the agent and a question about this work item. */
const AskAgent = ({ issueKey, status }: { issueKey: string; status: ItemView['status'] }) => {
  const prompt =
    status === 'VERIFIED'
      ? `Explain the verification evidence of ${issueKey}.`
      : `Why is the verification of ${issueKey} ${status === 'STALE' ? 'stale' : 'unverified'}, and what should we run again?`;
  return (
    <Button
      appearance="subtle"
      onClick={() => void rovo.open({ type: 'forge', agentKey: AGENT.key, agentName: AGENT.name, prompt })}
    >
      Ask Verification Impact Analyst
    </Button>
  );
};

/**
 * Work item panel "Still Verified?". Jira shows the panel title, so the
 * content starts straight with the status.
 */

type TrackedView = Extract<PanelView, { state: 'tracked' }>;
type Dialog = 'accept' | 'scope' | null;
type Notice = { appearance: 'success' | 'error'; title: string; text: string; issueKey?: string } | null;

const RATIONALE_MIN_CHARS = 10;
const ROLE_NAMES = { REQ: 'Requirement', RC: 'Risk control' } as const;
const COMMIT_LIMIT = 3;

const SeverityLozenge = ({ finding }: { finding: FindingView }) => {
  if (finding.waiver !== null) return <Lozenge appearance="new">Accepted</Lozenge>;
  return finding.severity === 'blocker' ? (
    <Lozenge appearance="removed">Blocker</Lozenge>
  ) : (
    <Lozenge appearance="moved">Warning</Lozenge>
  );
};

const Findings = ({ item }: { item: ItemView }) => (
  <Stack space="space.200">
    {item.findings.map((finding, index) => (
      <Stack key={`${finding.ruleId}-${index}`} space="space.075">
        <Inline space="space.100" alignBlock="center" shouldWrap>
          <SeverityLozenge finding={finding} />
          <Text weight="bold">{finding.ruleName}</Text>
        </Inline>
        <Text>{finding.explanation}</Text>
        <AffectsTests keys={finding.testCaseKeys} />
        {finding.note !== null && <Text>{finding.note}</Text>}
        {finding.commits.slice(0, COMMIT_LIMIT).map((commit) => (
          <CommitCard key={commit.commitSha} commit={commit} />
        ))}
        {finding.commits.length > COMMIT_LIMIT && (
          <Text size="small" color="color.text.subtle">
            and {plural(finding.commits.length - COMMIT_LIMIT, 'more commit')}
          </Text>
        )}
      </Stack>
    ))}
  </Stack>
);

const TestCases = ({ item }: { item: ItemView }) => (
  <DynamicTable
    label={`Test cases that verify ${item.key}`}
    head={{
      cells: [
        { key: 'testCase', content: 'Test case' },
        { key: 'state', content: 'Evidence' },
        { key: 'run', content: 'Latest run' },
      ],
    }}
    rows={item.testCases.map((testCase) => ({
      key: testCase.key,
      cells: [
        {
          key: 'testCase',
          content: (
            <Inline space="space.100" alignBlock="center" shouldWrap>
              <IssueLink issueKey={testCase.key} />
              <Text maxLines={1}>{testCase.summary}</Text>
            </Inline>
          ),
        },
        { key: 'state', content: <PairLozenge state={testCase.state} /> },
        { key: 'run', content: <RunSummary run={testCase.latest} /> },
      ],
    }))}
    emptyView={<Text>No test case is linked to this work item yet. Link one with a "verifies" link.</Text>}
  />
);

const toLines = (rules: readonly ScopeRuleView[], mode: 'include' | 'exclude'): string =>
  rules
    .filter((rule) => rule.mode === mode)
    .map((rule) => rule.pattern)
    .join('\n');

const fromLines = (text: string, mode: 'include' | 'exclude'): Array<{ pattern: string; mode: string }> =>
  text
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '')
    .map((pattern) => ({ pattern, mode }));

const Tracked = ({ view, reload }: { view: TrackedView; reload: () => Promise<void> }) => {
  const { item } = view;
  const [dialog, setDialog] = useState<Dialog>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<Notice>(null);
  const [rationale, setRationale] = useState('');
  const [dialogError, setDialogError] = useState<string | null>(null);
  const [include, setInclude] = useState(toLines(view.scope.rules, 'include'));
  const [exclude, setExclude] = useState(toLines(view.scope.rules, 'exclude'));

  const rovoEnabled = useRovoEnabled();
  const openFindings = item.findings.filter((finding) => finding.waiver === null);
  const accepted = item.findings.filter((finding) => finding.waiver !== null);
  const firstWaiver = accepted[0]?.waiver ?? null;
  const needsAttention = item.status !== 'VERIFIED';

  const closeDialog = () => {
    setDialog(null);
    setDialogError(null);
  };

  // The text fields are uncontrolled: a value sent back on every key press
  // through the UI Kit bridge can arrive late and overwrite fast typing. Each
  // field starts from these values when its dialog opens.
  const openAccept = () => {
    setRationale('');
    setDialog('accept');
  };
  const openScope = () => {
    setInclude(toLines(view.scope.rules, 'include'));
    setExclude(toLines(view.scope.rules, 'exclude'));
    setDialog('scope');
  };

  const run = async <T,>(
    name: string,
    functionKey: string,
    payload: Record<string, unknown> | undefined,
    onDone: (data: T) => Notice,
    inDialog: boolean,
  ) => {
    setBusy(name);
    setDialogError(null);
    setNotice(null);
    try {
      const result = await call<T>(functionKey, payload);
      if (!result.ok) {
        if (inDialog) setDialogError(result.message);
        else setNotice({ appearance: 'error', title: 'That did not work', text: result.message });
        return;
      }
      setNotice(onDone(result.data));
      closeDialog();
      await reload();
      // The right column shows the same status and does not know about the action otherwise.
      const changed: StatusChanged = { issueKey: item.key };
      void events.emit(STATUS_CHANGED_EVENT, changed).catch(() => undefined);
    } catch (error) {
      const text = error instanceof Error ? error.message : String(error);
      if (inDialog) setDialogError(text);
      else setNotice({ appearance: 'error', title: 'That did not work', text });
    } finally {
      setBusy(null);
    }
  };

  const requestReverification = () =>
    run<{ issueKey: string; existing: boolean }>(
      'reverify',
      'requestReverification',
      undefined,
      (data) =>
        data.existing
          ? {
              appearance: 'success',
              title: 'Re-verification is already requested',
              text: 'This open work item already asks for the tests to run again, so no new one was created:',
              issueKey: data.issueKey,
            }
          : {
              appearance: 'success',
              title: 'Re-verification requested',
              text: 'The status here updates by itself when the new test results arrive.',
              issueKey: data.issueKey,
            },
      false,
    );

  const accept = () => {
    // Count what the person saw: one card can stand for several engine findings.
    const cards = openFindings.length;
    return run<{ accepted: number }>(
      'accept',
      'acceptFindings',
      { rationale },
      () =>
        cards === 1
          ? {
              appearance: 'success',
              title: 'Finding accepted',
              text: 'It no longer blocks a release and stays visible here with your rationale.',
            }
          : {
              appearance: 'success',
              title: `${plural(cards, 'finding')} accepted`,
              text: 'They no longer block a release and stay visible here with your rationale.',
            },
      true,
    );
  };

  const withdraw = () =>
    run<{ withdrawn: number }>(
      'withdraw',
      'withdrawAcceptance',
      undefined,
      () => ({ appearance: 'success', title: 'Acceptance withdrawn', text: 'The findings count again.' }),
      false,
    );

  const saveScope = () =>
    run<{ saved: number }>(
      'scope',
      'saveScope',
      { rules: [...fromLines(include, 'include'), ...fromLines(exclude, 'exclude')] },
      () => ({ appearance: 'success', title: 'Code scope saved', text: 'The status was computed again with the new scope.' }),
      true,
    );

  return (
    <Stack space="space.200">
      <Inline space="space.100" alignBlock="center" shouldWrap>
        <StatusLozenge status={item.status} isBold />
        {item.blocking && <BlocksReleaseLozenge />}
        {accepted.length > 0 && openFindings.length === 0 && <Lozenge appearance="new">Accepted with rationale</Lozenge>}
        <Text size="small" color="color.text.subtle">
          {ROLE_NAMES[item.role]}, safety class {item.safetyClass}
        </Text>
      </Inline>

      {item.findings.length === 0 ? <Text>{item.reason}</Text> : <Findings item={item} />}

      {notice !== null && (
        <SectionMessage appearance={notice.appearance} title={notice.title}>
          <Inline space="space.100" alignBlock="center" shouldWrap>
            <Text>{notice.text}</Text>
            {notice.issueKey !== undefined && <IssueLink issueKey={notice.issueKey} />}
          </Inline>
        </SectionMessage>
      )}

      {firstWaiver !== null && (
        <SectionMessage appearance="discovery" title="Accepted with rationale">
          <Stack space="space.100" alignInline="start">
            <Text>{firstWaiver.rationale}</Text>
            <Inline space="space.100" alignBlock="center" shouldWrap>
              <User accountId={firstWaiver.acceptedBy} />
              <When at={firstWaiver.acceptedAt} />
            </Inline>
            <Text size="small" color="color.text.subtle">
              The acceptance covers exactly these findings. A new commit, a new failed run or another text change is not
              covered.
            </Text>
            {view.canAct && (
              <LoadingButton appearance="subtle" isLoading={busy === 'withdraw'} isDisabled={busy !== null} onClick={() => void withdraw()}>
                Withdraw acceptance
              </LoadingButton>
            )}
          </Stack>
        </SectionMessage>
      )}

      {view.reverification !== null && needsAttention && (
        <Inline space="space.100" alignBlock="center" shouldWrap>
          <Text size="small" color="color.text.subtle">
            Re-verification requested in
          </Text>
          <IssueLink issueKey={view.reverification.issueKey} />
          <When at={view.reverification.requestedAt} />
        </Inline>
      )}

      {needsAttention && view.canAct && (
        <Inline space="space.100" alignBlock="center" shouldWrap>
          <LoadingButton
            appearance="primary"
            isLoading={busy === 'reverify'}
            isDisabled={busy !== null}
            onClick={() => void requestReverification()}
          >
            Request re-verification
          </LoadingButton>
          <Button isDisabled={busy !== null || openFindings.length === 0} onClick={openAccept}>
            Accept with rationale
          </Button>
          {rovoEnabled && <AskAgent issueKey={item.key} status={item.status} />}
        </Inline>
      )}
      {(!needsAttention || !view.canAct) && rovoEnabled && (
        <Inline space="space.100" alignBlock="center">
          <AskAgent issueKey={item.key} status={item.status} />
        </Inline>
      )}
      {needsAttention && !view.canAct && (
        <Text size="small" color="color.text.subtle">
          You need permission to edit this work item to request re-verification or to accept findings.
        </Text>
      )}

      <Stack space="space.100">
        <Heading as="h4" size="xsmall">
          Test cases
        </Heading>
        <TestCases item={item} />
      </Stack>

      <GraphEvidence />

      <Inline space="space.100" alignBlock="center" shouldWrap>
        <Text size="small" color="color.text.subtle">
          {view.scope.inferredTotal === 0 && view.scope.rules.length === 0
            ? 'No code is in scope yet: no commit has referenced this work item.'
            : `Code in scope: ${plural(view.scope.inferredTotal, 'file')} from commits, ${plural(view.scope.rules.length, 'manual rule')}.`}
        </Text>
        <Button appearance="subtle" spacing="compact" onClick={openScope}>
          {view.canAct ? 'View or edit scope' : 'View scope'}
        </Button>
      </Inline>

      <ModalTransition>
        {dialog === 'accept' && (
          <Modal onClose={closeDialog}>
            <ModalHeader>
              <ModalTitle>
                {openFindings.length === 1 ? 'Accept this finding with a rationale' : `Accept ${plural(openFindings.length, 'finding')} with a rationale`}
              </ModalTitle>
            </ModalHeader>
            <ModalBody>
              <Stack space="space.150">
                <Text>
                  Accepting keeps the evidence as it is and lifts the block on a release. The findings stay visible on
                  this work item together with your name, the time and your rationale.
                </Text>
                <Stack space="space.100">
                  {openFindings.map((finding, index) => (
                    <Stack key={`${finding.ruleId}-${index}`} space="space.025">
                      <Text size="small" weight="bold">
                        {finding.ruleName}
                      </Text>
                      <Text size="small">{finding.explanation}</Text>
                      <AffectsTests keys={finding.testCaseKeys} />
                      {finding.note !== null && <Text size="small">{finding.note}</Text>}
                    </Stack>
                  ))}
                </Stack>
                <Stack space="space.050">
                  <Label labelFor="rationale">Rationale</Label>
                  <TextArea
                    id="rationale"
                    name="rationale"
                    defaultValue={rationale}
                    isRequired
                    onChange={(event) => setRationale(event.target.value)}
                  />
                  <HelperMessage>
                    Say why the out-of-date evidence is acceptable, for example what the commit changed and why the
                    verified behaviour is not affected.
                  </HelperMessage>
                  {dialogError !== null && <ErrorMessage>{dialogError}</ErrorMessage>}
                </Stack>
              </Stack>
            </ModalBody>
            <ModalFooter>
              <Button appearance="subtle" isDisabled={busy !== null} onClick={closeDialog}>
                Cancel
              </Button>
              <LoadingButton
                appearance="primary"
                isLoading={busy === 'accept'}
                isDisabled={rationale.trim().length < RATIONALE_MIN_CHARS}
                onClick={() => void accept()}
              >
                Accept
              </LoadingButton>
            </ModalFooter>
          </Modal>
        )}
        {dialog === 'scope' && (
          <Modal onClose={closeDialog} width="large">
            <ModalHeader>
              <ModalTitle>Code in scope of {item.key}</ModalTitle>
            </ModalHeader>
            <ModalBody>
              <Stack space="space.200">
                <Text>
                  A later change to these files makes the verification of {item.key} stale. Files are added
                  automatically when a commit references {item.key}.
                </Text>
                <Stack space="space.075">
                  <Heading as="h4" size="xsmall">
                    From commits
                  </Heading>
                  {view.scope.inferred.length === 0 ? (
                    <Text size="small" color="color.text.subtle">
                      No commit has referenced {item.key} yet.
                    </Text>
                  ) : (
                    <Inline space="space.075" shouldWrap>
                      {view.scope.inferred.map((entry) => (
                        <Code key={`${entry.repo}:${entry.path}`}>{entry.path}</Code>
                      ))}
                    </Inline>
                  )}
                  {view.scope.inferredTotal > view.scope.inferred.length && (
                    <Text size="small" color="color.text.subtle">
                      and {plural(view.scope.inferredTotal - view.scope.inferred.length, 'more file')}
                    </Text>
                  )}
                </Stack>
                <Stack space="space.050">
                  <Label labelFor="include">Also include</Label>
                  <TextArea
                    id="include"
                    name="include"
                    defaultValue={include}
                    isDisabled={!view.canAct}
                    onChange={(event) => setInclude(event.target.value)}
                  />
                  <HelperMessage>One path, directory (src/units/) or pattern (src/**/*.ts) per line.</HelperMessage>
                </Stack>
                <Stack space="space.050">
                  <Label labelFor="exclude">Exclude</Label>
                  <TextArea
                    id="exclude"
                    name="exclude"
                    defaultValue={exclude}
                    isDisabled={!view.canAct}
                    onChange={(event) => setExclude(event.target.value)}
                  />
                  <HelperMessage>Exclude wins over everything above, for example **/*.md for documentation.</HelperMessage>
                </Stack>
                {dialogError !== null && <ErrorMessage>{dialogError}</ErrorMessage>}
              </Stack>
            </ModalBody>
            <ModalFooter>
              <Button appearance="subtle" isDisabled={busy !== null} onClick={closeDialog}>
                {view.canAct ? 'Cancel' : 'Close'}
              </Button>
              {view.canAct && (
                <LoadingButton appearance="primary" isLoading={busy === 'scope'} onClick={() => void saveScope()}>
                  Save scope
                </LoadingButton>
              )}
            </ModalFooter>
          </Modal>
        )}
      </ModalTransition>
    </Stack>
  );
};

const Supporting = ({ view }: { view: Extract<PanelView, { state: 'supporting' }> }) => {
  if (view.role === 'CR') {
    return (
      <Text>
        This is a change request. A commit that references it counts as a traced change. Verification status is shown on
        requirements and risk controls.
      </Text>
    );
  }
  if (view.verifies.length === 0) {
    return (
      <Text>
        This test case does not verify anything yet. Link it to a requirement or risk control with a "verifies" link, and
        its next run will count as evidence.
      </Text>
    );
  }
  return (
    <Stack space="space.100">
      <Text>This test case verifies {plural(view.verifies.length, 'work item')}:</Text>
      {view.verifies.map((target) => (
        <Inline key={target.key} space="space.100" alignBlock="center" shouldWrap>
          <IssueLink issueKey={target.key} />
          <Text maxLines={1}>{target.summary}</Text>
          {target.status !== null && <StatusLozenge status={target.status} />}
        </Inline>
      ))}
    </Stack>
  );
};

const App = () => {
  const [view, setView] = useState<Load<PanelView>>({ status: 'loading' });
  const reload = useCallback(() => loadInto<PanelView>('getPanel', setView), []);

  useEffect(() => {
    void reload();
  }, [reload]);

  if (view.status === 'loading') return <LoadingState label="Checking verification evidence" />;
  if (view.status === 'error') {
    return (
      <ErrorState
        title="The verification status could not be loaded"
        message={view.message}
        forbidden={view.forbidden}
        onRetry={() => void reload()}
      />
    );
  }

  const { data } = view;
  if (data.state === 'not-ready') return <NotReadyState onRetry={() => void reload()} />;
  if (data.state === 'untracked') {
    return (
      <EmptyState
        header="Not tracked by Still Verified?"
        description="This work item is not a requirement, risk control, test case or change request. A Jira administrator chooses which work types are tracked in Jira settings, under Apps, Still Verified?."
      />
    );
  }
  if (data.state === 'supporting') return <Supporting view={data} />;
  return <Tracked view={data} reload={reload} />;
};

ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
