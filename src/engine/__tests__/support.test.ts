import { describe, expect, it } from 'vitest';
import {
  adfToText,
  compareIssueKeys,
  compareOrder,
  computeFingerprint,
  DEFAULT_SEVERITY_TABLE,
  isAfter,
  isSafetyClass,
  normalizePath,
  normalizeSeverityTable,
  pathMatchesPattern,
  stableKey,
} from '../index';

describe('event order', () => {
  it('orders by time first and arrival second', () => {
    expect(compareOrder({ at: 1, seq: 9 }, { at: 2, seq: 1 })).toBeLessThan(0);
    expect(compareOrder({ at: 2, seq: 1 }, { at: 2, seq: 2 })).toBeLessThan(0);
    expect(compareOrder({ at: 2, seq: 2 }, { at: 2, seq: 2 })).toBe(0);
    expect(isAfter({ at: 2, seq: 2 }, { at: 2, seq: 2 })).toBe(false);
    expect(isAfter({ at: 2, seq: 3 }, { at: 2, seq: 2 })).toBe(true);
  });
});

describe('path patterns', () => {
  it('normalizes separators and leading markers', () => {
    expect(normalizePath('./src\\units\\glucose.ts')).toBe('src/units/glucose.ts');
    expect(normalizePath('/src/a.ts ')).toBe('src/a.ts');
  });

  it('matches exact files and directories', () => {
    expect(pathMatchesPattern('src/units/glucose.ts', 'src/units/glucose.ts')).toBe(true);
    expect(pathMatchesPattern('src/units', 'src/units/glucose.ts')).toBe(true);
    expect(pathMatchesPattern('src/units/', 'src/units/deep/file.ts')).toBe(true);
    expect(pathMatchesPattern('src/units', 'src/units-old/glucose.ts')).toBe(false);
    expect(pathMatchesPattern('src/units/glucose.ts', 'src/units/glucose.tsx')).toBe(false);
  });

  it('supports *, ** and ? wildcards', () => {
    expect(pathMatchesPattern('src/*.ts', 'src/a.ts')).toBe(true);
    expect(pathMatchesPattern('src/*.ts', 'src/deep/a.ts')).toBe(false);
    expect(pathMatchesPattern('src/**/*.ts', 'src/a.ts')).toBe(true);
    expect(pathMatchesPattern('src/**/*.ts', 'src/deep/er/a.ts')).toBe(true);
    expect(pathMatchesPattern('**/*.md', 'README.md')).toBe(true);
    expect(pathMatchesPattern('src/**', 'src/deep/a.ts')).toBe(true);
    expect(pathMatchesPattern('src/unit?.ts', 'src/units.ts')).toBe(true);
    expect(pathMatchesPattern('src/unit?.ts', 'src/unit/s.ts')).toBe(false);
  });

  it('treats regular expression characters literally and never matches an empty pattern', () => {
    expect(pathMatchesPattern('src/a+b(1).ts', 'src/a+b(1).ts')).toBe(true);
    expect(pathMatchesPattern('src/a.ts', 'src/abts')).toBe(false);
    expect(pathMatchesPattern('', 'src/a.ts')).toBe(false);
    expect(pathMatchesPattern('  ', 'src/a.ts')).toBe(false);
  });
});

describe('content fingerprint', () => {
  const base = { summary: 'Convert glucose units', description: 'Convert mmol/L to mg/dL before the threshold check.' };

  it('ignores whitespace differences', () => {
    const spaced = {
      summary: '  Convert   glucose units ',
      description: 'Convert mmol/L to mg/dL\n\n before the threshold   check.',
    };
    expect(computeFingerprint(spaced)).toBe(computeFingerprint(base));
  });

  it('changes when the wording, a unit or the letter case changes', () => {
    const fingerprint = computeFingerprint(base);
    expect(computeFingerprint({ ...base, description: base.description.replace('mg/dL', 'mg/L') })).not.toBe(fingerprint);
    expect(computeFingerprint({ ...base, summary: 'Convert glucose unit' })).not.toBe(fingerprint);
    expect(computeFingerprint({ ...base, description: base.description.replace('mmol/L', 'Mmol/L') })).not.toBe(fingerprint);
  });

  it('keeps summary and description apart', () => {
    expect(computeFingerprint({ summary: 'a b', description: 'c' })).not.toBe(
      computeFingerprint({ summary: 'a', description: 'b c' }),
    );
  });

  it('reads text from ADF and ignores formatting marks', () => {
    const plain = {
      type: 'doc',
      content: [
        { type: 'paragraph', content: [{ type: 'text', text: 'Convert mmol/L to mg/dL' }] },
        { type: 'paragraph', content: [{ type: 'text', text: 'before the threshold check.' }] },
      ],
    };
    const formatted = {
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [
            { type: 'text', text: 'Convert ' },
            { type: 'text', text: 'mmol/L', marks: [{ type: 'strong' }] },
            { type: 'text', text: ' to mg/dL' },
          ],
        },
        { type: 'paragraph', content: [{ type: 'text', text: 'before the threshold check.' }] },
      ],
    };
    expect(adfToText(plain)).toBe('Convert mmol/L to mg/dL\nbefore the threshold check.\n\n');
    expect(computeFingerprint({ summary: 's', description: adfToText(formatted) })).toBe(
      computeFingerprint({ summary: 's', description: adfToText(plain) }),
    );
  });

  it('reads inline nodes and tolerates missing or odd values', () => {
    const doc = {
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [
            { type: 'text', text: 'Owner ' },
            { type: 'mention', attrs: { id: 'abc', text: '@Dana' } },
            { type: 'hardBreak' },
            { type: 'status', attrs: { text: 'DRAFT' } },
            { type: 'mediaSingle', content: [{ type: 'media', attrs: { id: 'file-1' } }] },
          ],
        },
      ],
    };
    expect(adfToText(doc)).toContain('Owner @Dana\nDRAFT');
    expect(adfToText(doc)).not.toContain('file-1');
    expect(adfToText(null)).toBe('');
    expect(adfToText(undefined)).toBe('');
    expect(adfToText('plain text')).toBe('plain text');
    expect(adfToText({ type: 'doc' })).toBe('');
  });
});

describe('severity table', () => {
  it('matches the defaults from the brief', () => {
    const blockers = (safetyClass: 'A' | 'B' | 'C') =>
      Object.entries(DEFAULT_SEVERITY_TABLE[safetyClass])
        .filter(([, severity]) => severity === 'blocker')
        .map(([ruleId]) => ruleId.slice(0, 2));
    expect(blockers('A')).toEqual([]);
    expect(blockers('B')).toEqual(['R3', 'R6']);
    expect(blockers('C')).toEqual(['R1', 'R2', 'R3', 'R4', 'R6']);
  });

  it('fills gaps and rejects unknown values with the defaults', () => {
    expect(normalizeSeverityTable(undefined)).toEqual(DEFAULT_SEVERITY_TABLE);
    expect(normalizeSeverityTable('nonsense')).toEqual(DEFAULT_SEVERITY_TABLE);
    const custom = normalizeSeverityTable({ C: { R1_STALE_VERIFICATION: 'warning', R6_FAILED_VERIFICATION: 'off' }, X: {} });
    expect(custom.C.R1_STALE_VERIFICATION).toBe('warning');
    expect(custom.C.R6_FAILED_VERIFICATION).toBe('blocker');
    expect(custom.B).toEqual(DEFAULT_SEVERITY_TABLE.B);
    expect(Object.keys(custom)).toEqual(['A', 'B', 'C']);
  });

  it('recognises safety classes', () => {
    expect(isSafetyClass('B')).toBe(true);
    expect(isSafetyClass('b')).toBe(false);
    expect(isSafetyClass(undefined)).toBe(false);
  });
});

describe('helpers', () => {
  it('sorts issue keys naturally', () => {
    expect(['TC-10', 'TC-2', 'AB-3', 'TC-1'].sort(compareIssueKeys)).toEqual(['AB-3', 'TC-1', 'TC-2', 'TC-10']);
  });

  it('builds cause keys that depend on every part and on their boundaries', () => {
    expect(stableKey(['a', 'b'])).toBe(stableKey(['a', 'b']));
    expect(stableKey(['a', 'b'])).not.toBe(stableKey(['ab']));
    expect(stableKey(['a', 'b'])).not.toBe(stableKey(['b', 'a']));
  });
});
