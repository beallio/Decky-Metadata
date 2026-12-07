import { routerHook } from "@decky/api";
import type { ComponentType } from "react";
import { PLAYTIME_ROUTES } from "../routes";
import { AssociationsPage } from "./AssociationsPage";
import { GameActivityPage } from "./GameActivityPage";
import { ManualAdjustPage } from "./ManualAdjustPage";
import { ReportsPage } from "./ReportsPage";
import { TrackingStatusPage } from "./TrackingStatusPage";

type GameRouteProps = { match?: { params?: { gameId?: string } } };
const GameRoute: ComponentType<GameRouteProps> = ({ match }) => (
  <GameActivityPage gameId={match?.params?.gameId ?? ""} />
);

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
