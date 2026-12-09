import { events, view } from '@forge/bridge';
import { EXPORT_READY_EVENT, EXPORT_RECORD_EVENT } from '../shared/exportEvents';
import type { ExportRecord } from '../shared/exportEvents';

/**
 * Copy and download buttons for the change impact record. They live in a
 * small Custom UI frame because UI Kit cannot reach the clipboard or start a
 * download; the frame can, after a real click. The record comes from the UI
 * Kit page through the Events API.
 */

const copyButton = document.getElementById('copy') as HTMLButtonElement;
const downloadButton = document.getElementById('download') as HTMLButtonElement;
const status = document.getElementById('status') as HTMLSpanElement;

let record: ExportRecord | null = null;

const say = (text: string, tone: 'neutral' | 'success' | 'error' = 'neutral'): void => {
  status.textContent = text;
  status.className = `status status-${tone}`;
};

const isRecord = (value: unknown): value is ExportRecord =>
  typeof value === 'object' &&
  value !== null &&
  typeof (value as ExportRecord).text === 'string' &&
  typeof (value as ExportRecord).fileName === 'string';

copyButton.addEventListener('click', async () => {
  if (!record) return;
  try {
    await navigator.clipboard.writeText(record.text);
    say('Copied to the clipboard.', 'success');
  } catch {
    say('This browser blocked copying. Select the text above and copy it.', 'error');
  }
});

downloadButton.addEventListener('click', () => {
  if (!record) return;
  const url = URL.createObjectURL(new Blob([record.text], { type: 'text/markdown;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = record.fileName;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  say(`Downloaded ${record.fileName}.`, 'success');
});

const start = async (): Promise<void> => {
  // Design tokens follow the Jira theme, light or dark.
  await view.theme.enable();
  await events.on(EXPORT_RECORD_EVENT, (payload: unknown) => {
    if (!isRecord(payload)) return;
    record = payload;
    copyButton.disabled = false;
    downloadButton.disabled = false;
    say('');
  });
  // Ask the page for the record: it may have been sent before this frame was listening.
  await events.emit(EXPORT_READY_EVENT, {});
};

void start().catch(() => say('The export buttons could not start. Select the text above and copy it.', 'error'));
