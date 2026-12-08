/**
 * Event ordering.
 *
 * The engine has no commit graph, so "after" is decided by time first and by
 * arrival order second. Limits of this approach are described in
 * docs/ENGINE.md.
 */

export interface Ordered {
  /** Epoch milliseconds: commit time or run time. */
  at: number;
  /** Arrival order. Only used when two events carry the same time. */
  seq: number;
}

export const compareOrder = (a: Ordered, b: Ordered): number => {
  if (a.at !== b.at) return a.at < b.at ? -1 : 1;
  if (a.seq !== b.seq) return a.seq < b.seq ? -1 : 1;
  return 0;
};

/** True when `a` happened strictly after `b`. */
export const isAfter = (a: Ordered, b: Ordered): boolean => compareOrder(a, b) > 0;
