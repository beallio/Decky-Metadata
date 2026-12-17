import { useEffect, useState } from "react";
import { perGameOverallStatistics } from "./api";
import { PLAYTIME_EXTENDED_PALETTE } from "./components/reportsStyles";

type RankedGame = { game: { id: string; name: string }; totalTime: number };

/** Ranks games by all-time play time so each game keeps one color in every report view. */
export function rankedGameColors(allTime: readonly RankedGame[]): Map<string, string> {
  const sorted = allTime
    .slice()
    .sort((left, right) => (right.totalTime - left.totalTime) || left.game.name.localeCompare(right.game.name));
  return new Map(sorted.map((item, index) => [
    item.game.id,
    PLAYTIME_EXTENDED_PALETTE[index % PLAYTIME_EXTENDED_PALETTE.length]!,
  ]));
}

/**
 * Colors for the games in one view, most-played first. A game keeps its ranked color unless a
 * game earlier in the list already uses it; then it takes the first color still free.
 */
export function assignGameColors(gameIds: readonly string[], ranked: ReadonlyMap<string, string>): Map<string, string> {
  const used = new Set<string>();
  const colors = new Map<string, string>();
  for (const id of gameIds) {
    let color = ranked.get(id);
    if (!color || used.has(color)) {
      color = PLAYTIME_EXTENDED_PALETTE.find((candidate) => !used.has(candidate))
        ?? PLAYTIME_EXTENDED_PALETTE[colors.size % PLAYTIME_EXTENDED_PALETTE.length]!;
    }
    used.add(color);
    colors.set(id, color);
  }
  return colors;
}

/** All-device ranked colors, refetched whenever `refreshKey` changes. */
export function useRankedGameColors(active: boolean, refreshKey: unknown): Map<string, string> {
  const [ranked, setRanked] = useState<Map<string, string>>(() => new Map());
  useEffect(() => {
    if (!active) return;
    let cancelled = false;
    void perGameOverallStatistics("all").then((stats) => {
      if (!cancelled && Array.isArray(stats)) setRanked(rankedGameColors(stats));
    }).catch(() => undefined);
    return () => { cancelled = true; };
  }, [active, refreshKey]);
  return ranked;
}
