import {
  ButtonItem,
  ConfirmModal,
  DialogControlsSection,
  DropdownItem,
  Field,
  Navigation,
} from "@decky/ui";
import { SettingsSectionHeader } from "../../components/SettingsSectionHeader";
import {
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ComponentProps,
  type ComponentType,
  type CSSProperties,
} from "react";
import {
  allTimeSummary,
  getGameTrackingStatus,
  perGameOverallStatistics,
  removeGameTrackingStatus,
  setGameTrackingStatus,
} from "../api";
import type { PlaytimeOverallStats, TrackingStatus } from "../api";
import { playtimeController } from "../controller";
import { formatPlaytimeDate, formatPlaytimeDuration } from "../formatters";
import { PLAYTIME_ROUTES, playtimeAdjustRoute, playtimeGameRoute } from "../routes";
import { formatNumber, translateBackendError, useT } from "../../i18n";
import { editorFocusTargetClassName } from "../../metadataEditorStyles";
import { inlineStatusStyle } from "../../styles";
import { colors, fontSize, fontWeight } from "../../tokens";
import { useOwnedModals } from "./ownedModals";

const TRACKING_STATUSES: readonly TrackingStatus[] = ["default", "pause", "hidden", "ignore"];

const EditorButtonItem = ButtonItem as ComponentType<
  ComponentProps<typeof ButtonItem> & { className?: string }
>;

const summaryGridStyle: CSSProperties = {
  display: "grid",
  gridTemplateColumns: "repeat(3, minmax(0, 1fr))",
  gap: 12,
  marginBottom: 16,
};

const statCardStyle: CSSProperties = {
  background: "rgba(255, 255, 255, 0.04)",
  border: "1px solid rgba(255, 255, 255, 0.07)",
  borderRadius: 5,
  padding: "12px 14px",
  display: "flex",
  flexDirection: "column",
  gap: 3,
  minWidth: 0,
};

const statLabelStyle: CSSProperties = {
  fontSize: 10.5,
  fontWeight: fontWeight.bold,
  letterSpacing: "0.06em",
  textTransform: "uppercase",
  color: colors.textSecondary,
};

const statValueStyle: CSSProperties = {
  fontSize: 20,
  fontWeight: fontWeight.bold,
  color: colors.text,
  fontVariantNumeric: "tabular-nums",
  whiteSpace: "nowrap",
  overflow: "hidden",
  textOverflow: "ellipsis",
};

const statSubStyle: CSSProperties = {
  fontSize: fontSize.xs,
  color: colors.textSecondary,
  whiteSpace: "nowrap",
  overflow: "hidden",
  textOverflow: "ellipsis",
};

export function usePlaytimeEditorAvailability(): boolean {
  const snapshot = useSyncExternalStore(playtimeController.subscribe, playtimeController.getSnapshot);
  return Boolean(
    snapshot.settingsLoaded
    && snapshot.settings.enabled
    && !snapshot.conflict.pluginName
    && snapshot.currentUser,
  );
}

export type PlayTimeEditorTabProps = {
  appId: number;
  steamAppId: number | null;
  onOpenPlaytimeSettings: () => void;
};

export function PlayTimeEditorTab({
  appId,
  steamAppId,
  onOpenPlaytimeSettings,
}: PlayTimeEditorTabProps): JSX.Element {
  const t = useT();
  const snapshot = useSyncExternalStore(playtimeController.subscribe, playtimeController.getSnapshot);
  const showOwned = useOwnedModals();
  const rawGameId = String(appId);
  const matchedSteamId = steamAppId && steamAppId > 0 ? String(steamAppId) : null;

  const [overall, setOverall] = useState<PlaytimeOverallStats[]>([]);
  const [firstSessions, setFirstSessions] = useState<Record<string, string>>({});
  const [trackingStatus, setTrackingStatus] = useState<TrackingStatus>("default");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const selectionGeneration = useRef(0);

  useEffect(() => {
    let cancelled = false;
    selectionGeneration.current += 1;
    // Switching game or account must not leave the previous summary, rule or busy state on screen.
    setOverall([]);
    setFirstSessions({});
    setTrackingStatus("default");
    setBusy(false);
    setError("");
    const summaryPromise = typeof allTimeSummary === "function"
      ? allTimeSummary(snapshot.scope).catch(() => null)
      : Promise.resolve(null);
    const trackingPromise = typeof getGameTrackingStatus === "function"
      ? getGameTrackingStatus(rawGameId).catch(() => "default" as TrackingStatus)
      : Promise.resolve("default" as TrackingStatus);
    void Promise.all([
      perGameOverallStatistics(snapshot.scope),
      summaryPromise,
      trackingPromise,
    ]).then(([items, summary, status]) => {
      if (cancelled) return;
      setOverall(items);
      setFirstSessions(summary?.first_sessions ?? {});
      setTrackingStatus(status);
    }).catch((cause: unknown) => {
      if (cancelled) return;
      setError(translateBackendError(cause));
    });
    return () => {
      cancelled = true;
      selectionGeneration.current += 1;
    };
  }, [rawGameId, snapshot.currentUser, snapshot.scope]);

  const matchedEntry = overall.find((item) => item.game.id === rawGameId)
    ?? (matchedSteamId ? overall.find((item) => item.game.id === matchedSteamId) : undefined);
  const effectiveGameId = matchedEntry?.game.id ?? rawGameId;

  useEffect(() => {
    if (effectiveGameId === rawGameId || trackingStatus !== "default") return;
    if (typeof getGameTrackingStatus !== "function") return;
    let cancelled = false;
    void getGameTrackingStatus(effectiveGameId).then((status) => {
      if (!cancelled && status !== "default") setTrackingStatus(status);
    }).catch(() => undefined);
    return () => { cancelled = true; };
  }, [effectiveGameId, rawGameId, trackingStatus]);

  const totalTime = matchedEntry?.totalTime ?? 0;
  const totalSessions = matchedEntry?.totalSessions ?? 0;
  const hasData = totalTime > 0 || totalSessions > 0;
  const avgSeconds = totalSessions > 0 && totalTime > 0 ? Math.round(totalTime / totalSessions) : 0;
  const lastPlayedDate = matchedEntry?.lastSession?.date ?? null;
  const firstRecordedDate = firstSessions[effectiveGameId] ?? firstSessions[rawGameId] ?? null;
  const displayTime = snapshot.settings.displayTime;

  const updateTrackingRule = async (next: TrackingStatus) => {
    if (busy || next === trackingStatus) return;
    const generation = selectionGeneration.current;
    setBusy(true);
    setError("");
    try {
      const ok = next === "default"
        ? await removeGameTrackingStatus(effectiveGameId)
        : await setGameTrackingStatus({ game_id: effectiveGameId, status: next });
      if (selectionGeneration.current !== generation) return;
      if (!ok) {
        setError(t("playtimeScreens.ruleFailure"));
      } else {
        setTrackingStatus(next);
        await playtimeController.refreshOverview();
      }
    } catch (cause: unknown) {
      if (selectionGeneration.current !== generation) return;
      setError(translateBackendError(cause));
    } finally {
      if (selectionGeneration.current === generation) setBusy(false);
    }
  };

  const handleTrackingChange = (next: TrackingStatus) => {
    if (next === trackingStatus) return;
    if (next === "default") {
      showOwned(
        <ConfirmModal
          strTitle={t("playtimeScreens.removeRuleTitle")}
          strDescription={t("playtimeScreens.removeRuleBody")}
          onOK={() => { void updateTrackingRule("default"); }}
        />,
      );
      return;
    }
    void updateTrackingRule(next);
  };

  const scopeLabel = snapshot.scope === "all"
    ? t("playtimeScreens.allDevices")
    : t("playtimeScreens.thisDevice");

  return (
    <>
      <DialogControlsSection>
        <SettingsSectionHeader>{t("playtimeScreens.editorActivityHeading")}</SettingsSectionHeader>
        <div style={summaryGridStyle} data-playtime-editor-summary="">
          <div style={statCardStyle}>
            <span style={statLabelStyle}>{t("playtimeScreens.allTime")}</span>
            <span style={statValueStyle}>{formatPlaytimeDuration(totalTime, displayTime)}</span>
            <span style={statSubStyle}>
              {hasData ? scopeLabel : t("playtimeScreens.editorNoPlaytimeYet")}
            </span>
          </div>
          <div style={statCardStyle}>
            <span style={statLabelStyle}>{t("playtimeScreens.sessions")}</span>
            <span style={statValueStyle}>{formatNumber(totalSessions)}</span>
            <span style={statSubStyle}>
              {hasData && avgSeconds > 0
                ? t("playtimeScreens.avgSession", { value: formatPlaytimeDuration(avgSeconds, displayTime) })
                : t("playtimeScreens.editorLaunchToTrack")}
            </span>
          </div>
          <div style={statCardStyle}>
            <span style={statLabelStyle}>{t("playtimeScreens.editorLastPlayedLabel")}</span>
            <span style={statValueStyle}>{lastPlayedDate ? formatPlaytimeDate(lastPlayedDate) : "—"}</span>
            <span style={statSubStyle}>
              {firstRecordedDate
                ? t("playtimeScreens.firstRecordedMeta", { date: formatPlaytimeDate(firstRecordedDate) })
                : t("playtimeScreens.editorNoSessionsRecorded")}
            </span>
          </div>
        </div>
        <EditorButtonItem
          className={editorFocusTargetClassName}
          label={t("playtimeScreens.gameActivity")}
          description={t("playtimeScreens.editorActivityDescription")}
          layout="inline"
          bottomSeparator="standard"
          onClick={() => Navigation.Navigate(playtimeGameRoute(effectiveGameId))}
        >
          {t("playtimeScreens.editorOpenActivityAction")}
        </EditorButtonItem>
        <EditorButtonItem
          className={editorFocusTargetClassName}
          label={t("playtimeScreens.manualAdjust")}
          description={t("playtimeScreens.editorAdjustDescription")}
          layout="inline"
          bottomSeparator="none"
          onClick={() => Navigation.Navigate(playtimeAdjustRoute(effectiveGameId))}
        >
          {t("playtimeScreens.editorAdjustAction")}
        </EditorButtonItem>
      </DialogControlsSection>

      <DialogControlsSection>
        <SettingsSectionHeader>{t("playtimeScreens.editorTrackingHeading")}</SettingsSectionHeader>
        <DropdownItem
          label={t("playtimeScreens.trackingStatus")}
          description={t("playtimeScreens.trackingLegend")}
          selectedOption={trackingStatus}
          disabled={busy}
          bottomSeparator="none"
          rgOptions={TRACKING_STATUSES.map((status) => ({
            data: status,
            label: t(status === "default" ? "playtimeSetup.trackNormally" : `playtimeScreens.${status}`),
          }))}
          onChange={(option) => handleTrackingChange(option.data as TrackingStatus)}
        />
      </DialogControlsSection>

      <DialogControlsSection>
        <SettingsSectionHeader>{t("playtimeSetup.otherActions")}</SettingsSectionHeader>
        <EditorButtonItem
          className={editorFocusTargetClassName}
          label={t("playtimeSetup.linkedGames")}
          layout="inline"
          bottomSeparator="standard"
          onClick={() => Navigation.Navigate(PLAYTIME_ROUTES.associations)}
        >
          {t("playtimeScreens.manageAction")}
        </EditorButtonItem>
        <EditorButtonItem
          className={editorFocusTargetClassName}
          label={t("playtimeScreens.editorSettingsLabel")}
          description={t("playtimeScreens.editorSettingsDescription")}
          layout="inline"
          bottomSeparator="none"
          onClick={onOpenPlaytimeSettings}
        >
          {t("editor.artwork.openSettingsAction")}
        </EditorButtonItem>
      </DialogControlsSection>

      {error ? (
        <DialogControlsSection>
          <Field focusable={false} childrenLayout="below" bottomSeparator="none">
            <div className={editorFocusTargetClassName} style={inlineStatusStyle("error")}>{error}</div>
          </Field>
        </DialogControlsSection>
      ) : null}
    </>
  );
}
