import { sha256Hex } from './hash';

/**
 * Content fingerprint: a hash of the text that matters in a requirement or
 * risk control. Formatting, whitespace and attachments do not change it, so
 * making a word bold does not invalidate a verification, while changing a
 * threshold or a unit does.
 */

const FINGERPRINT_VERSION = 'v1';

export const normalizeText = (text: string): string => text.normalize('NFC').replace(/\s+/g, ' ').trim();

interface AdfNode {
  type?: unknown;
  text?: unknown;
  attrs?: unknown;
  content?: unknown;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const attrText = (attrs: unknown, name: string): string => {
  if (!isRecord(attrs)) return '';
  const value = attrs[name];
  return typeof value === 'string' || typeof value === 'number' ? String(value) : '';
};

/** Inline nodes whose meaning lives in attributes rather than in a text child. */
const inlineText = (node: AdfNode): string | null => {
  switch (node.type) {
    case 'text':
      return typeof node.text === 'string' ? node.text : '';
    case 'hardBreak':
      return '\n';
    case 'mention':
      return attrText(node.attrs, 'text') || attrText(node.attrs, 'id');
    case 'emoji':
      return attrText(node.attrs, 'text') || attrText(node.attrs, 'shortName');
    case 'status':
      return attrText(node.attrs, 'text');
    case 'date':
      return attrText(node.attrs, 'timestamp');
    case 'inlineCard':
    case 'blockCard':
    case 'embedCard':
      return attrText(node.attrs, 'url');
    default:
      return null;
  }
};

/**
 * Plain text of an Atlassian Document Format value. Marks (bold, colour, links
 * around text) are ignored. Media nodes are skipped: their ids change when a
 * file is re-uploaded, which is not a change of the requirement.
 */
export const adfToText = (value: unknown): string => {
  if (typeof value === 'string') return value;
  const parts: string[] = [];
  const walk = (node: unknown): void => {
    if (!isRecord(node)) return;
    const adf = node as AdfNode;
    const inline = inlineText(adf);
    if (inline !== null) {
      parts.push(inline);
      return;
    }
    if (Array.isArray(adf.content)) {
      for (const child of adf.content) walk(child);
      // Block boundary: keeps "a" and "b" in two paragraphs from becoming "ab".
      parts.push('\n');
    }
  };
  walk(value);
  return parts.join('');
};

export interface FingerprintSource {
  summary: string;
  /** Plain text of the description. Use `adfToText` for ADF values. */
  description: string;
}

export const computeFingerprint = (source: FingerprintSource): string =>
  sha256Hex([FINGERPRINT_VERSION, normalizeText(source.summary), normalizeText(source.description)].join('\n'));
