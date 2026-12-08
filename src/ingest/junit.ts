import { XMLParser, XMLValidator } from 'fast-xml-parser';
import type { RunResult } from '../engine/types';
import { extractIssueKeys } from './keys';

/**
 * JUnit XML reader. A test is matched to a Jira test case by the work item key
 * in its name or class name, for example `name="LAB-21 converts mmol/L"`.
 */

export interface JUnitTestCase {
  name: string;
  classname: string;
  outcome: RunResult;
}

export type JUnitParseResult = { ok: true; testCases: JUnitTestCase[] } | { ok: false; message: string };

const ARRAY_TAGS = new Set(['testsuite', 'testcase']);

const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  // Attribute values stay strings: a test named "123" is not a number.
  parseAttributeValue: false,
  parseTagValue: false,
  allowBooleanAttributes: true,
  isArray: (tagName) => ARRAY_TAGS.has(tagName),
  maxNestedTags: 50,
});

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const attribute = (node: Record<string, unknown>, name: string): string => {
  const value = node[`@_${name}`];
  return typeof value === 'string' ? value : '';
};

const outcomeOf = (testCase: Record<string, unknown>): RunResult => {
  if ('failure' in testCase || 'error' in testCase) return 'failed';
  if ('skipped' in testCase) return 'skipped';
  return 'passed';
};

export const parseJUnit = (xml: string): JUnitParseResult => {
  // JUnit reports need neither a DTD nor custom entities. Refusing them removes
  // the entity expansion class of problems before the parser sees the input.
  if (/<!DOCTYPE|<!ENTITY/i.test(xml)) {
    return { ok: false, message: 'JUnit XML must not contain a DOCTYPE or ENTITY declaration.' };
  }
  const validation = XMLValidator.validate(xml);
  if (validation !== true) {
    return { ok: false, message: `JUnit XML is not well formed: ${validation.err.msg} (line ${validation.err.line}).` };
  }

  let root: unknown;
  try {
    root = parser.parse(xml);
  } catch (error) {
    return { ok: false, message: `JUnit XML could not be parsed: ${error instanceof Error ? error.message : 'unknown error'}.` };
  }
  if (!isRecord(root) || !('testsuites' in root || 'testsuite' in root)) {
    return { ok: false, message: 'JUnit XML must have a <testsuites> or <testsuite> root element.' };
  }

  const testCases: JUnitTestCase[] = [];
  const walk = (node: unknown): void => {
    if (Array.isArray(node)) {
      for (const entry of node) walk(entry);
      return;
    }
    if (!isRecord(node)) return;
    const cases = node.testcase;
    if (Array.isArray(cases)) {
      for (const testCase of cases) {
        if (!isRecord(testCase)) continue;
        testCases.push({
          name: attribute(testCase, 'name'),
          classname: attribute(testCase, 'classname'),
          outcome: outcomeOf(testCase),
        });
      }
    }
    // Suites may be nested.
    walk(node.testsuite);
    walk(node.testsuites);
  };
  walk(root);

  return { ok: true, testCases };
};

export interface KeyedResult {
  testCaseKey: string;
  result: RunResult;
}

/**
 * One result per work item key. When several tests carry the same key, one
 * failure makes the result "failed"; it is "passed" only if at least one test
 * passed and none failed.
 */
export const resultsByIssueKey = (testCases: readonly JUnitTestCase[]): KeyedResult[] => {
  const byKey = new Map<string, RunResult>();
  for (const testCase of testCases) {
    for (const key of extractIssueKeys(`${testCase.name} ${testCase.classname}`)) {
      const current = byKey.get(key);
      if (current === 'failed' || testCase.outcome === 'failed') byKey.set(key, 'failed');
      else if (current === 'passed' || testCase.outcome === 'passed') byKey.set(key, 'passed');
      else byKey.set(key, 'skipped');
    }
  }
  return [...byKey.entries()].map(([testCaseKey, result]) => ({ testCaseKey, result }));
};
