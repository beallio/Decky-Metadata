// Lane geometry shared with reportsStyles: pitch 22px, block 18px, 5px first offset.
export const TIMELINE_LANE_PITCH = 22;
export const TIMELINE_BLOCK_HEIGHT = 18;
export const TIMELINE_TRACK_PADDING = 5;
// Blocks render at least 0.8% of the day wide; reserve that width when packing lanes.
export const TIMELINE_MIN_BLOCK_MIN = 0.008 * 1440;

export type TimelineLaneItem = { startMin: number; durMin: number };

// First-fit packing: a session reuses the first lane whose last drawn window already ended,
// so tracks appear only where the rendered blocks overlap.
export function assignTimelineLanes<T extends TimelineLaneItem>(
  items: readonly T[],
): { items: (T & { lane: number })[]; laneCount: number } {
  const laneEnds: number[] = [];
  const placed = items
    .slice()
    .sort((left, right) => left.startMin - right.startMin || left.durMin - right.durMin)
    .map((item) => {
      const start = Math.max(0, item.startMin);
      const end = start + Math.max(TIMELINE_MIN_BLOCK_MIN, item.durMin);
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
