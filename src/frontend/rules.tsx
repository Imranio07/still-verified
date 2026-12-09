import React, { useCallback, useEffect, useState } from 'react';
import {
  Button,
  DynamicTable,
  Heading,
  HelperMessage,
  Inline,
  Label,
  LoadingButton,
  SectionMessage,
  Select,
  Stack,
  Text,
  Textfield,
  Toggle,
} from '@forge/react';
import { RULE_IDS_ORDERED } from '../shared/api';
import type { RoleName, RuleIdName, RulesSettings, RulesView, SafetyClassName } from '../shared/api';
import { call, ErrorState, loadInto, LoadingState, plural, When } from './ui';
import type { Load } from './ui';

/**
 * Settings tab "Rules": which work types play which role, what blocks a
 * release at each safety class, and the safety class of each project.
 */

interface Option {
  label: string;
  value: string;
}

const ROLES: Array<{ role: RoleName; name: string; help: string }> = [
  { role: 'REQ', name: 'Requirements', help: 'Work items that must be verified by test cases.' },
  { role: 'RC', name: 'Risk controls', help: 'Risk control measures that must be verified by test cases.' },
  { role: 'TC', name: 'Test cases', help: 'Work items whose key appears in the name of an automated test.' },
  { role: 'CR', name: 'Change requests', help: 'Work items that justify a code change.' },
];

const RULES: Record<RuleIdName, { name: string; help: string }> = {
  R1_STALE_VERIFICATION: {
    name: 'Code changed after test',
    help: 'A commit touched the code in scope after the latest passing run.',
  },
  R2_REQUIREMENT_DRIFT: {
    name: 'Text changed after test',
    help: 'The text of the requirement or risk control changed after the latest passing run.',
  },
  R3_UNVERIFIED_RISK_CONTROL: {
    name: 'Risk control not verified',
    help: 'A risk control has no valid, current test evidence.',
  },
  R4_MISSING_VERIFICATION: {
    name: 'Verification missing',
    help: 'A requirement has no test case, or a linked test case has never run.',
  },
  R5_UNTRACED_CHANGE: {
    name: 'Untraced change',
    help: 'A commit references no requirement, risk control or change request.',
  },
  R6_FAILED_VERIFICATION: { name: 'Test failed', help: 'The latest run of a linked test case failed.' },
};

const CLASSES: SafetyClassName[] = ['A', 'B', 'C'];
const CLASS_OPTIONS: Option[] = CLASSES.map((value) => ({ label: `Class ${value}`, value }));

const toLabels = (text: string): string[] =>
  text
    .split(',')
    .map((label) => label.trim())
    .filter((label) => label !== '');

export const RulesTab = () => {
  const [view, setView] = useState<Load<RulesView>>({ status: 'loading' });
  const [draft, setDraft] = useState<RulesSettings | null>(null);
  const [labelText, setLabelText] = useState<Record<RoleName, string>>({ REQ: '', RC: '', TC: '', CR: '' });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [dirty, setDirty] = useState(false);
  // The label fields are uncontrolled: a value sent back on every key press
  // through the UI Kit bridge can arrive late and overwrite fast typing.
  // A new version remounts them with the stored labels after a load or save.
  const [fieldsVersion, setFieldsVersion] = useState(0);

  const adopt = useCallback((state: Load<RulesView>) => {
    setView(state);
    if (state.status !== 'ready') return;
    setDraft(state.data.settings);
    setLabelText({
      REQ: state.data.settings.labels.REQ.join(', '),
      RC: state.data.settings.labels.RC.join(', '),
      TC: state.data.settings.labels.TC.join(', '),
      CR: state.data.settings.labels.CR.join(', '),
    });
    setFieldsVersion((version) => version + 1);
    setDirty(false);
  }, []);
  const reload = useCallback(() => loadInto<RulesView>('getRules', adopt), [adopt]);

  useEffect(() => {
    void reload();
  }, [reload]);

  if (view.status === 'loading' || (view.status === 'ready' && draft === null)) {
    return <LoadingState label="Loading the rules" />;
  }
  if (view.status === 'error') {
    return (
      <ErrorState
        title="The rules could not be loaded"
        message={view.message}
        forbidden={view.forbidden}
        onRetry={() => void reload()}
      />
    );
  }
  const { data } = view;
  const settings = draft as RulesSettings;
  const typeOptions: Option[] = data.issueTypes.map((type) => ({ label: type.name, value: type.id }));
  const linkOptions: Option[] = data.linkTypes.map((type) => ({ label: type.name, value: type.id }));

  const change = (next: RulesSettings) => {
    setDraft(next);
    setDirty(true);
  };

  const save = async () => {
    setSaving(true);
    setError(null);
    try {
      const payload: RulesSettings = {
        ...settings,
        labels: { REQ: toLabels(labelText.REQ), RC: toLabels(labelText.RC), TC: toLabels(labelText.TC), CR: toLabels(labelText.CR) },
      };
      const result = await call<RulesView>('saveRules', { settings: payload });
      if (result.ok) adopt({ status: 'ready', data: result.data });
      else setError(result.message);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setSaving(false);
    }
  };

  const { resync } = data;
  const applying = resync.state === 'queued' || resync.state === 'running';

  return (
    <Stack space="space.400">
      {applying && (
        <SectionMessage appearance="information" title="Applying the rules to tracked work items">
          <Stack space="space.100" alignInline="start">
            <Text>
              This runs in the background and usually takes less than a minute. Statuses on work items update when it
              finishes.
            </Text>
            <Button onClick={() => void reload()}>Check progress</Button>
          </Stack>
        </SectionMessage>
      )}
      {resync.state === 'failed' && (
        <SectionMessage appearance="error" title="The rules were saved but not applied everywhere">
          <Text>{resync.message ?? 'Save the rules again to retry.'}</Text>
        </SectionMessage>
      )}
      {resync.state === 'done' && resync.finishedAt !== null && (
        <Inline space="space.100" alignBlock="center" shouldWrap>
          <Text size="small" color="color.text.subtle">
            Rules last applied to {plural(resync.workItemsEvaluated, 'requirement or risk control', 'requirements and risk controls')}
          </Text>
          <When at={resync.finishedAt} />
          {resync.message !== null && (
            <Text size="small" color="color.text.subtle">
              {resync.message}
            </Text>
          )}
        </Inline>
      )}

      <Stack space="space.200">
        <Stack space="space.050">
          <Heading as="h3" size="small">
            Work types
          </Heading>
          <Text>
            Choose which Jira work types play each role. Work types are matched by id, so renaming or translating them
            changes nothing. A work item without a mapped work type can still take a role through a label.
          </Text>
        </Stack>
        {ROLES.map(({ role, name, help }) => (
          <Inline key={role} space="space.200" alignBlock="start" shouldWrap>
            <Stack space="space.050" grow="fill">
              <Label labelFor={`types-${role}`}>{name}: work types</Label>
              <Select
                inputId={`types-${role}`}
                isMulti
                options={typeOptions}
                placeholder="No work type"
                value={typeOptions.filter((option) => (settings.issueTypeIds[role] || []).includes(option.value))}
                onChange={(selected) =>
                  change({
                    ...settings,
                    issueTypeIds: { ...settings.issueTypeIds, [role]: ((selected as Option[] | null) || []).map((option) => option.value) },
                  })
                }
              />
              <HelperMessage>{help}</HelperMessage>
            </Stack>
            <Stack space="space.050" grow="fill">
              <Label labelFor={`labels-${role}`}>{name}: labels</Label>
              <Textfield
                key={`labels-${role}-${fieldsVersion}`}
                id={`labels-${role}`}
                name={`labels-${role}`}
                defaultValue={labelText[role]}
                placeholder="No label"
                onChange={(event) => {
                  const text = event.target.value;
                  setLabelText((current) => ({ ...current, [role]: text }));
                  setDirty(true);
                }}
              />
              <HelperMessage>Separate several labels with commas.</HelperMessage>
            </Stack>
          </Inline>
        ))}
        <Stack space="space.050">
          <Label labelFor="link-types">Link types that mean "test case verifies"</Label>
          <Select
            inputId="link-types"
            isMulti
            options={linkOptions}
            placeholder="Verifies or Relates, by name"
            value={linkOptions.filter((option) => (settings.verifyLinkTypeIds || []).includes(option.value))}
            onChange={(selected) =>
              change({ ...settings, verifyLinkTypeIds: ((selected as Option[] | null) || []).map((option) => option.value) })
            }
          />
          <HelperMessage>
            A link of one of these types between a test case and a requirement or risk control counts as "verifies", in
            either direction. While none is chosen, link types named Verifies or Relates are used.
          </HelperMessage>
        </Stack>
      </Stack>

      <Stack space="space.150">
        <Stack space="space.050">
          <Heading as="h3" size="small">
            What blocks a release
          </Heading>
          <Text>
            Switch on the findings that block at each safety class. The rest are shown as warnings. Class C is the
            strictest.
          </Text>
        </Stack>
        <DynamicTable
          label="Blocking findings by safety class"
          head={{
            cells: [
              { key: 'rule', content: 'Finding' },
              ...CLASSES.map((safetyClass) => ({ key: safetyClass, content: `Class ${safetyClass}` })),
            ],
          }}
          rows={RULE_IDS_ORDERED.map((ruleId) => ({
            key: ruleId,
            cells: [
              {
                key: 'rule',
                content: (
                  <Stack space="space.025">
                    <Text weight="medium">{RULES[ruleId].name}</Text>
                    <Text size="small" color="color.text.subtle">
                      {RULES[ruleId].help}
                    </Text>
                  </Stack>
                ),
              },
              ...CLASSES.map((safetyClass) => ({
                key: safetyClass,
                content: (
                  <Toggle
                    id={`${ruleId}-${safetyClass}`}
                    label={`${RULES[ruleId].name} blocks at class ${safetyClass}`}
                    isChecked={settings.severityTable[safetyClass][ruleId] === 'blocker'}
                    onChange={() =>
                      change({
                        ...settings,
                        severityTable: {
                          ...settings.severityTable,
                          [safetyClass]: {
                            ...settings.severityTable[safetyClass],
                            [ruleId]: settings.severityTable[safetyClass][ruleId] === 'blocker' ? 'warning' : 'blocker',
                          },
                        },
                      })
                    }
                  />
                ),
              })),
            ],
          }))}
        />
      </Stack>

      <Stack space="space.150">
        <Stack space="space.050">
          <Heading as="h3" size="small">
            Safety classes
          </Heading>
          <Text>
            The software safety class of each project decides which findings block. One work item can differ from its
            project through the label sv-class-a, sv-class-b or sv-class-c.
          </Text>
        </Stack>
        <Inline space="space.200" alignBlock="end" shouldWrap>
          <Stack space="space.050">
            <Label labelFor="default-class">Projects without their own class</Label>
            <Select
              inputId="default-class"
              options={CLASS_OPTIONS}
              isSearchable={false}
              value={CLASS_OPTIONS.find((option) => option.value === settings.defaultSafetyClass)}
              onChange={(selected) => change({ ...settings, defaultSafetyClass: (selected as Option).value as SafetyClassName })}
            />
          </Stack>
          {(data.projects || []).map((projectKey) => {
            const options: Option[] = [{ label: `Default (class ${settings.defaultSafetyClass})`, value: '' }, ...CLASS_OPTIONS];
            return (
              <Stack key={projectKey} space="space.050">
                <Label labelFor={`class-${projectKey}`}>Project {projectKey}</Label>
                <Select
                  inputId={`class-${projectKey}`}
                  options={options}
                  isSearchable={false}
                  value={options.find((option) => option.value === (settings.projectSafetyClass[projectKey] ?? ''))}
                  onChange={(selected) => {
                    const next = { ...settings.projectSafetyClass };
                    const value = (selected as Option).value;
                    if (value === '') delete next[projectKey];
                    else next[projectKey] = value as SafetyClassName;
                    change({ ...settings, projectSafetyClass: next });
                  }}
                />
              </Stack>
            );
          })}
        </Inline>
        {(data.projects || []).length === 0 && (
          <Text size="small" color="color.text.subtle">
            Projects appear here once they have tracked work items.
          </Text>
        )}
      </Stack>

      <Stack space="space.075">
        <Heading as="h3" size="small">
          Release check
        </Heading>
        <Text>
          Add the workflow validator "Still Verified? release check" to the transition into Done. A work item with the label
          sv-release then cannot move on while a requirement or risk control in its project blocks a release, and a
          requirement or risk control that blocks a release cannot move on itself. The demo project gets the check
          automatically.
        </Text>
      </Stack>

      {error !== null && (
        <SectionMessage appearance="error" title="The rules were not saved">
          <Text>{error}</Text>
        </SectionMessage>
      )}
      <Inline space="space.100" alignBlock="center">
        <LoadingButton appearance="primary" isLoading={saving} isDisabled={!dirty} onClick={() => void save()}>
          Save rules
        </LoadingButton>
        <Button appearance="subtle" isDisabled={!dirty || saving} onClick={() => void reload()}>
          Discard changes
        </Button>
        {dirty && (
          <Text size="small" color="color.text.subtle">
            Saving applies the rules to every tracked work item in the background.
          </Text>
        )}
      </Inline>
    </Stack>
  );
};
