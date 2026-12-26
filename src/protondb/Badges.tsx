import { Navigation } from "@decky/ui";
import { useEffect, useState } from "react";
import type { ComponentType, ReactNode } from "react";
import { useT } from "../i18n";
import { getNativeOverview, metadataMatchRevisionSnapshot, subscribeMetadataMatchChanges } from "../steam/core";
import { protonDbBadgeController } from "./controller";
import { getResolvedProtonDbAppId, resolveProtonDbAppId, savedProtonDbAppId } from "./identity";
import { ProtonDbIcon, protonDbTierLabel } from "./Icon";

export type NativeProtonDbButtonProps = {
  className: string;
  direction: "bottom";
  onClick: () => void;
  toolTipContent: string;
  "aria-label": string;
  bNavStop?: boolean;
  children?: ReactNode;
};

function useBadgeSnapshot(displayedAppId: number) {
  // The compared values keep an unchanged badge from rendering twice while its page opens.
  const [, setSnapshot] = useState(protonDbBadgeController.getSnapshot());
  const [, setMatchRevision] = useState(metadataMatchRevisionSnapshot());
  useEffect(() => {
    const refresh = () => {
      setSnapshot(protonDbBadgeController.getSnapshot());
      setMatchRevision(metadataMatchRevisionSnapshot());
    };
    const unsubscribe = protonDbBadgeController.subscribe(refresh);
    const unsubscribeMatch = subscribeMetadataMatchChanges(appId => {
      if (appId === displayedAppId) refresh();
    });
    refresh();
    return () => { unsubscribe(); unsubscribeMatch(); };
  }, [displayedAppId]);
  return protonDbBadgeController.getSnapshot();
}

function useSourceAppId(displayedAppId: number, overview: unknown, active: boolean) {
  const name = getNativeOverview(displayedAppId)?.display_name ??
    (overview && typeof overview === "object" && "display_name" in overview ? overview.display_name : "");
  const savedId = savedProtonDbAppId(displayedAppId);
  const knownId = getResolvedProtonDbAppId(displayedAppId, overview);
  const [resolved, setResolved] = useState<{ displayedAppId: number; name: unknown; savedId: number | null; id: number | null } | null>(null);
  useEffect(() => {
    if (!active || knownId !== undefined) return;
    let cancelled = false;
    void resolveProtonDbAppId(displayedAppId, overview).then(id => {
      if (!cancelled) setResolved({ displayedAppId, name, savedId, id });
    });
    return () => { cancelled = true; };
  }, [displayedAppId, name, savedId, active, knownId]);
  if (!active) return null;
  if (knownId !== undefined) return knownId;
  return resolved?.displayedAppId === displayedAppId && resolved.name === name && resolved.savedId === savedId ? resolved.id : null;
}

function useBadgeTier(sourceAppId: number | null, active: boolean) {
  const tier = active && sourceAppId !== null ? protonDbBadgeController.getRating(sourceAppId).tier : null;
  const [, setTier] = useState(tier);
  useEffect(() => {
    if (!active || sourceAppId === null) return;
    const refresh = () => setTier(protonDbBadgeController.getRating(sourceAppId).tier);
    const unsubscribe = protonDbBadgeController.subscribeRating(sourceAppId, refresh);
    refresh();
    return unsubscribe;
  }, [sourceAppId, active]);
  return tier;
}

export function ProtonDbGameButton({ displayedAppId, overview, Button, className }: {
  displayedAppId: number;
  overview: unknown;
  Button: ComponentType<NativeProtonDbButtonProps>;
  className: string;
}) {
  const t = useT();
  const snapshot = useBadgeSnapshot(displayedAppId);
  const active = snapshot.effectiveEnabled && snapshot.settings.gameView;
  const sourceAppId = useSourceAppId(displayedAppId, overview, active);
  const tier = useBadgeTier(sourceAppId, active);
  if (!tier || sourceAppId === null) return null;
  const label = t("protondb.badge", { tier: protonDbTierLabel(tier) });
  return (
    <Button className={className} direction="bottom" bNavStop onClick={() => {
      Navigation.NavigateToExternalWeb(`https://www.protondb.com/app/${sourceAppId}`);
    }} toolTipContent={label} aria-label={label}>
      <ProtonDbIcon tier={tier} />
    </Button>
  );
}
