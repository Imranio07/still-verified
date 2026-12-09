/** Events between the Release readiness page and its export frame. */
export const EXPORT_READY_EVENT = 'still-verified:export-ready';
export const EXPORT_RECORD_EVENT = 'still-verified:export-record';

export interface ExportRecord {
  text: string;
  fileName: string;
}
