import { describe, expect, it } from 'vitest';
import { DEFAULT_SEVERITY_TABLE } from '../../engine/severity';
import {
  classifyIssue,
  DEFAULT_MAPPING,
  DEFAULT_SETTINGS,
  isMappedIssueType,
  isVerifyLinkType,
  normalizeSettings,
  resolveSafetyClass,
  safetyClassFromLabels,
} from '../settings';
import { generateToken, hashToken, tokenHint, tokenMatchesHash, TOKEN_PREFIX } from '../token';

describe('settings', () => {
  it('uses safe defaults when nothing is stored', () => {
    expect(normalizeSettings(undefined)).toEqual(DEFAULT_SETTINGS);
    expect(DEFAULT_SETTINGS.defaultSafetyClass).toBe('C');
    expect(DEFAULT_SETTINGS.severityTable).toEqual(DEFAULT_SEVERITY_TABLE);
    expect(DEFAULT_SETTINGS.mapping).toEqual(DEFAULT_MAPPING);
  });

  it('keeps valid stored values and drops damaged ones', () => {
    const settings = normalizeSettings({
      defaultSafetyClass: 'B',
      projectSafetyClass: { LAB: 'A', bad: 'C', OPS: 'Z', TOOLONGPROJECTKEY: 'B' },
      mapping: {
        issueTypeIds: { REQ: [' 10041 ', '10041', 10042, 'has space', '', null], TC: '10050' },
        labels: { RC: [], REQ: ['  Software-Req ', 'software-req', 7] },
        verifyLinkTypeIds: ['10007'],
        verifyLinkTypeNames: ['Tests'],
      },
      severityTable: { A: { R6_FAILED_VERIFICATION: 'blocker' } },
    });
    expect(settings.defaultSafetyClass).toBe('B');
    expect(settings.projectSafetyClass).toEqual({ LAB: 'A' });
    expect(settings.mapping.issueTypeIds.REQ).toEqual(['10041', '10042']);
    // Not an array: fall back to the default (nothing mapped) instead of guessing.
    expect(settings.mapping.issueTypeIds.TC).toEqual([]);
    // An explicit empty list is a valid choice: no label marks a risk control.
    expect(settings.mapping.labels.RC).toEqual([]);
    expect(settings.mapping.labels.REQ).toEqual(['Software-Req']);
    expect(settings.mapping.labels.TC).toEqual(['sv-test-case']);
    expect(settings.mapping.verifyLinkTypeIds).toEqual(['10007']);
    expect(settings.mapping.verifyLinkTypeNames).toEqual(['Tests']);
    expect(settings.severityTable.A.R6_FAILED_VERIFICATION).toBe('blocker');
    expect(settings.severityTable.C).toEqual(DEFAULT_SEVERITY_TABLE.C);
  });

  const mapped = normalizeSettings({
    mapping: { issueTypeIds: { REQ: ['10041'], RC: ['10042'], TC: ['10043'], CR: ['10044'] } },
  }).mapping;

  it('classifies by work type id first, then by label', () => {
    expect(classifyIssue(mapped, '10041', [])).toBe('REQ');
    expect(classifyIssue(mapped, '10042', [])).toBe('RC');
    expect(classifyIssue(mapped, '10001', ['backend', 'SV-Test-Case'])).toBe('TC');
    expect(classifyIssue(mapped, '10041', ['sv-test-case'])).toBe('REQ');
    expect(classifyIssue(mapped, '10001', ['sv-requirement', 'sv-risk-control'])).toBe('RC');
    expect(classifyIssue(mapped, '10001', ['other'])).toBeNull();
    expect(classifyIssue(mapped, '', [])).toBeNull();
  });

  it('never classifies by work type name, which Jira translates per user', () => {
    // Before setup no work type is mapped, whatever it is called.
    expect(classifyIssue(DEFAULT_MAPPING, 'Requirement', [])).toBeNull();
    expect(classifyIssue(DEFAULT_MAPPING, '', ['sv-requirement'])).toBe('REQ');
    expect(isMappedIssueType(DEFAULT_MAPPING, 'Requirement')).toBe(false);
    expect(isMappedIssueType(mapped, '10043')).toBe(true);
    expect(isMappedIssueType(mapped, '10001')).toBe(false);
    expect(isMappedIssueType(mapped, '')).toBe(false);
  });

  it('matches verification links by id once ids are configured, by name before that', () => {
    expect(isVerifyLinkType(DEFAULT_MAPPING, { id: '10003', name: 'relates' })).toBe(true);
    expect(isVerifyLinkType(DEFAULT_MAPPING, { id: '10003', name: 'Blocks' })).toBe(false);
    expect(isVerifyLinkType(DEFAULT_MAPPING, {})).toBe(false);

    const byId = normalizeSettings({ mapping: { verifyLinkTypeIds: ['10007'] } }).mapping;
    expect(isVerifyLinkType(byId, { id: '10007', name: 'Проверяет' })).toBe(true);
    // The name no longer counts, even though "Relates" is still in the name list.
    expect(isVerifyLinkType(byId, { id: '10003', name: 'Relates' })).toBe(false);
    expect(isVerifyLinkType(byId, { name: 'Verifies' })).toBe(false);
  });

  it('resolves the safety class: work item override, then project, then default', () => {
    const settings = normalizeSettings({ defaultSafetyClass: 'B', projectSafetyClass: { LAB: 'C' } });
    expect(resolveSafetyClass(settings, 'LAB', 'A')).toBe('A');
    expect(resolveSafetyClass(settings, 'LAB', null)).toBe('C');
    expect(resolveSafetyClass(settings, 'OPS', null)).toBe('B');
  });
});

describe('safety class labels', () => {
  it('reads the class from a label and ignores other labels', () => {
    expect(safetyClassFromLabels(['backend', 'sv-class-b'])).toBe('B');
    expect(safetyClassFromLabels(['SV-Class-A'])).toBe('A');
    expect(safetyClassFromLabels(['sv-class-d', 'class-c', 'sv-class-'])).toBeNull();
    expect(safetyClassFromLabels([])).toBeNull();
  });

  it('takes the strictest class when several labels are present', () => {
    expect(safetyClassFromLabels(['sv-class-a', 'sv-class-c', 'sv-class-b'])).toBe('C');
  });
});

describe('ingestion token', () => {
  it('generates long random tokens with a recognisable prefix', () => {
    const first = generateToken();
    const second = generateToken();
    expect(first.startsWith(TOKEN_PREFIX)).toBe(true);
    expect(first.length).toBeGreaterThanOrEqual(40);
    expect(first).not.toBe(second);
    expect(tokenHint(first)).toBe(first.slice(-4));
  });

  it('matches only the token that produced the stored hash', () => {
    const token = generateToken();
    const stored = hashToken(token);
    expect(stored).toMatch(/^[0-9a-f]{64}$/);
    expect(tokenMatchesHash(token, stored)).toBe(true);
    expect(tokenMatchesHash(`${token}x`, stored)).toBe(false);
    expect(tokenMatchesHash('', stored)).toBe(false);
    expect(tokenMatchesHash(token, 'not-a-hash')).toBe(false);
    expect(tokenMatchesHash(token, '')).toBe(false);
  });
});
