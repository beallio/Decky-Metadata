import { routerHook } from "@decky/api";
import { useParams } from "@decky/ui";
import type { ComponentType } from "react";
import { PLAYTIME_ROUTES } from "../routes";
import { AssociationsPage } from "./AssociationsPage";
import { DailyReportPage } from "./DailyReportPage";
import { GameActivityPage } from "./GameActivityPage";
import { ManualAdjustPage } from "./ManualAdjustPage";
import { ReportsPage } from "./ReportsPage";
import { TrackingStatusPage } from "./TrackingStatusPage";

const decodeGameIdParam = (gameId: string): string => {
  try {
    return decodeURIComponent(gameId);
  } catch {
    return "";
  }
};

type GameRouteProps = { gameId?: string };
const GameRoute: ComponentType<GameRouteProps> = () => {
  const { gameId = "" } = useParams<{ gameId: string }>();
  return <GameActivityPage gameId={decodeGameIdParam(gameId)} />;
};

const DayRoute: ComponentType<{ date?: string }> = () => {
  const { date = "" } = useParams<{ date: string }>();
  return <DailyReportPage date={decodeGameIdParam(date)} />;
};

const AdjustGameRoute: ComponentType<GameRouteProps> = () => {
  const { gameId = "" } = useParams<{ gameId: string }>();
  return <ManualAdjustPage initialGameId={decodeGameIdParam(gameId)} />;
};

const routes: Array<[string, ComponentType]> = [
  [PLAYTIME_ROUTES.reports, ReportsPage],
  [PLAYTIME_ROUTES.day, DayRoute],
  [PLAYTIME_ROUTES.game, GameRoute],
  [PLAYTIME_ROUTES.adjust, ManualAdjustPage],
  [PLAYTIME_ROUTES.adjustGame, AdjustGameRoute],
  [PLAYTIME_ROUTES.tracking, TrackingStatusPage],
  [PLAYTIME_ROUTES.associations, AssociationsPage],
];

export function registerPlaytimeRoutes(): () => void {
  for (const [path, component] of routes) routerHook.addRoute(path, component, { exact: true });
  return () => {
    for (const [path] of routes) routerHook.removeRoute(path);
  };
}
