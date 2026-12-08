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
        issueTypes: { REQ: ['  Software Requirement ', 'software requirement', 7, ''], TC: 'Test' },
        labels: { RC: [] },
        verifyLinkTypes: ['Tests'],
      },
      severityTable: { A: { R6_FAILED_VERIFICATION: 'blocker' } },
    });
    expect(settings.defaultSafetyClass).toBe('B');
    expect(settings.projectSafetyClass).toEqual({ LAB: 'A' });
    expect(settings.mapping.issueTypes.REQ).toEqual(['Software Requirement']);
    // Not an array: fall back to the default instead of mapping nothing.
    expect(settings.mapping.issueTypes.TC).toEqual(['Test Case']);
    // An explicit empty list is a valid choice: no label marks a risk control.
    expect(settings.mapping.labels.RC).toEqual([]);
    expect(settings.mapping.verifyLinkTypes).toEqual(['Tests']);
    expect(settings.severityTable.A.R6_FAILED_VERIFICATION).toBe('blocker');
    expect(settings.severityTable.C).toEqual(DEFAULT_SEVERITY_TABLE.C);
  });

  it('classifies by work type first, then by label, ignoring case', () => {
    expect(classifyIssue(DEFAULT_MAPPING, 'Requirement', [])).toBe('REQ');
    expect(classifyIssue(DEFAULT_MAPPING, 'risk control', [])).toBe('RC');
    expect(classifyIssue(DEFAULT_MAPPING, 'Task', ['backend', 'SV-Test-Case'])).toBe('TC');
    expect(classifyIssue(DEFAULT_MAPPING, 'Requirement', ['sv-test-case'])).toBe('REQ');
    expect(classifyIssue(DEFAULT_MAPPING, 'Task', ['sv-requirement', 'sv-risk-control'])).toBe('RC');
    expect(classifyIssue(DEFAULT_MAPPING, 'Task', ['other'])).toBeNull();
    expect(classifyIssue(DEFAULT_MAPPING, '', [])).toBeNull();
  });

  it('recognises mapped work types and verification link types', () => {
    expect(isMappedIssueType(DEFAULT_MAPPING, 'test case')).toBe(true);
    expect(isMappedIssueType(DEFAULT_MAPPING, 'Story')).toBe(false);
    expect(isVerifyLinkType(DEFAULT_MAPPING, 'verifies')).toBe(true);
    expect(isVerifyLinkType(DEFAULT_MAPPING, 'Blocks')).toBe(false);
  });

  it('resolves the safety class: work item override, then project, then default', () => {
    const settings = normalizeSettings({ defaultSafetyClass: 'B', projectSafetyClass: { LAB: 'C' } });
    expect(resolveSafetyClass(settings, 'LAB', 'A')).toBe('A');
    expect(resolveSafetyClass(settings, 'LAB', null)).toBe('C');
    expect(resolveSafetyClass(settings, 'OPS', null)).toBe('B');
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
