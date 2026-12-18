/** Full-screen PlayTime routes. Kept apart from `/decky-metadata/:appid` so they cannot collide. */
export const PLAYTIME_ROUTES = {
  reports: "/decky-metadata-playtime/reports",
  day: "/decky-metadata-playtime/day/:date",
  game: "/decky-metadata-playtime/game/:gameId",
  tracking: "/decky-metadata-playtime/tracking",
  associations: "/decky-metadata-playtime/associations",
  adjust: "/decky-metadata-playtime/adjust",
  adjustGame: "/decky-metadata-playtime/adjust/:gameId",
} as const;

export type PlaytimeRouteKey = keyof typeof PLAYTIME_ROUTES;

export function playtimeDayRoute(date: string): string {
  return PLAYTIME_ROUTES.day.replace(":date", encodeURIComponent(date));
}

export function playtimeGameRoute(gameId: string): string {
  return PLAYTIME_ROUTES.game.replace(":gameId", encodeURIComponent(gameId));
}

export function playtimeAdjustRoute(gameId?: string): string {
  if (!gameId) return PLAYTIME_ROUTES.adjust;
  return PLAYTIME_ROUTES.adjustGame.replace(":gameId", encodeURIComponent(gameId));
}
