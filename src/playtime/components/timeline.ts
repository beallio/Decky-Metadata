// Lane geometry shared with reportsStyles: pitch 16px, block 12px, 4px first offset.
export const TIMELINE_LANE_PITCH = 16;
export const TIMELINE_BLOCK_HEIGHT = 12;
export const TIMELINE_TRACK_PADDING = 4;

export type TimelineLaneItem = { startMin: number; durMin: number };

// First-fit packing: a session reuses the first lane whose last window already ended, so
// tracks appear only where real time windows overlap.
export function assignTimelineLanes<T extends TimelineLaneItem>(
  items: readonly T[],
): { items: (T & { lane: number })[]; laneCount: number } {
  const laneEnds: number[] = [];
  const placed = items
    .slice()
    .sort((left, right) => left.startMin - right.startMin || left.durMin - right.durMin)
    .map((item) => {
      const start = Math.max(0, item.startMin);
      const end = start + Math.max(0, item.durMin);
      let lane = laneEnds.findIndex((laneEnd) => laneEnd <= start);
      if (lane < 0) {
        lane = laneEnds.length;
        laneEnds.push(end);
      } else {
        laneEnds[lane] = end;
      }
      return { ...item, lane };
    });
  return { items: placed, laneCount: Math.max(1, laneEnds.length) };
}
