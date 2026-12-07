import { routerHook } from "@decky/api";
import { useParams } from "@decky/ui";
import type { ComponentType } from "react";
import { PLAYTIME_ROUTES } from "../routes";
import { AssociationsPage } from "./AssociationsPage";
import { GameActivityPage } from "./GameActivityPage";
import { ManualAdjustPage } from "./ManualAdjustPage";
import { ReportsPage } from "./ReportsPage";
import { TrackingStatusPage } from "./TrackingStatusPage";

type GameRouteProps = { gameId?: string };
const GameRoute: ComponentType<GameRouteProps> = () => {
  const { gameId = "" } = useParams<{ gameId: string }>();
  let decodedGameId = "";
  try {
    decodedGameId = decodeURIComponent(gameId);
  } catch {
    // A malformed route parameter is treated as a missing game ID.
  }
  return <GameActivityPage gameId={decodedGameId} />;
};

const routes: Array<[string, ComponentType]> = [
  [PLAYTIME_ROUTES.reports, ReportsPage],
  [PLAYTIME_ROUTES.game, GameRoute],
  [PLAYTIME_ROUTES.adjust, ManualAdjustPage],
  [PLAYTIME_ROUTES.tracking, TrackingStatusPage],
  [PLAYTIME_ROUTES.associations, AssociationsPage],
];

export function registerPlaytimeRoutes(): () => void {
  for (const [path, component] of routes) routerHook.addRoute(path, component, { exact: true });
  return () => {
    for (const [path] of routes) routerHook.removeRoute(path);
  };
}
