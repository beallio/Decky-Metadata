import {
  ButtonItem,
  ConfirmModal,
  DialogControlsSection,
  Field,
  Focusable,
  TextField,
  ToggleField,
  showModal,
} from "@decky/ui";
import { SettingsSectionHeader } from "../../components/SettingsSectionHeader";
import { useState, type CSSProperties } from "react";
import { formatDate, formatDateTime, formatTime, translateBackendError, useT } from "../../i18n";
import { inlineStatusStyle } from "../../styles";
import { deleteSession, updateSession } from "../api";
import type { PlaytimeSession } from "../api";
import { playtimeController } from "../controller";
import { formatPlaytimeDuration, type PlaytimeDisplayTime } from "../formatters";
import { DurationControls } from "./DurationControls";
import { useOwnedModals, type ModalHandle } from "./ownedModals";
import { PlayTimeScrollPanel } from "./PlayTimeScrollPanel";
import { playtimeReportsClass, playtimeReportsCss } from "./reportsStyles";

const MODAL_SCROLL_STYLE: CSSProperties = {
  maxHeight: "48vh",
  overflowY: "auto",
  marginTop: 10,
  padding: "10px 8px",
  borderTop: "1px solid rgba(255, 255, 255, 0.08)",
  borderBottom: "1px solid rgba(255, 255, 255, 0.08)",
  boxSizing: "border-box",
};

export function parseSessionDateTime(iso: string): { datePart: string; timePart: string; secondsPart: number } {
  const match = /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?/.exec(iso.trim());
  if (match) {
    return {
      datePart: match[1]!,
      timePart: `${match[2]}:${match[3]}`,
      secondsPart: match[4] ? Number(match[4]) : 0,
    };
  }
  const parsed = new Date(iso);
  if (Number.isFinite(parsed.getTime())) {
    const y = parsed.getFullYear();
    const mo = String(parsed.getMonth() + 1).padStart(2, "0");
    const d = String(parsed.getDate()).padStart(2, "0");
    const h = String(parsed.getHours()).padStart(2, "0");
    const mi = String(parsed.getMinutes()).padStart(2, "0");
    return { datePart: `${y}-${mo}-${d}`, timePart: `${h}:${mi}`, secondsPart: parsed.getSeconds() };
  }
  return { datePart: "", timePart: "00:00", secondsPart: 0 };
}

export function buildSessionIso(datePart: string, timePart: string, secondsPart = 0): string | null {
  const dateMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(datePart.trim());
  const timeMatch = /^(\d{1,2}):(\d{2})$/.exec(timePart.trim());
  if (!dateMatch || !timeMatch) return null;
  const year = Number(dateMatch[1]);
  const month = Number(dateMatch[2]);
  const day = Number(dateMatch[3]);
  const hour = Number(timeMatch[1]);
  const minute = Number(timeMatch[2]);
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour < 0 || hour > 23 || minute < 0 || minute > 59) {
    return null;
  }
  const probe = new Date(year, month - 1, day, hour, minute, secondsPart);
  if (
    !Number.isFinite(probe.getTime())
    || probe.getFullYear() !== year
    || probe.getMonth() !== month - 1
    || probe.getDate() !== day
  ) {
    return null;
  }
  const sec = String(Math.max(0, Math.min(59, Math.floor(secondsPart)))).padStart(2, "0");
  return `${dateMatch[1]}-${dateMatch[2]}-${dateMatch[3]}T${String(hour).padStart(2, "0")}:${timeMatch[2]}:${sec}`;
}

export function formatSessionWindowLabel(iso: string, durationSeconds: number): string {
  const start = new Date(iso);
  if (!Number.isFinite(start.getTime())) return iso;
  if (durationSeconds < 0) return formatDateTime(start);
  const end = new Date(start.getTime() + durationSeconds * 1000);
  const sameDay = start.getFullYear() === end.getFullYear()
    && start.getMonth() === end.getMonth()
    && start.getDate() === end.getDate();
  return `${formatDate(start, { month: "short", day: "numeric" })} · ${formatTime(start)} – ${sameDay ? formatTime(end) : formatDateTime(end)}`;
}

export type ConfirmDeleteSessionOptions = {
  session: PlaytimeSession;
  gameName: string;
  isRemote: boolean;
  displayTime: PlaytimeDisplayTime;
  t: (key: string, options?: Record<string, unknown>) => string;
  onDeleted: () => void | Promise<void>;
  onError?: (message: string) => void;
  /** Opens the dialog; owners pass their `useOwnedModals` so it closes with them. */
  show?: (modal: JSX.Element) => ModalHandle | undefined;
};

export function confirmDeletePlaytimeSession({
  session,
  gameName,
  isRemote,
  displayTime,
  t,
  onDeleted,
  onError,
  show = showModal,
}: ConfirmDeleteSessionOptions): void {
  const sessionId = session.sessionId;
  if (!sessionId) return;
  const windowLabel = formatSessionWindowLabel(session.date, session.duration);
  const durationLabel = formatPlaytimeDuration(Math.abs(session.duration), displayTime);
  const description = isRemote
    ? t("playtimeScreens.deleteSessionRemoteBody", {
      window: windowLabel,
      duration: durationLabel,
      game: gameName,
    })
    : t("playtimeScreens.deleteSessionBody", {
      window: windowLabel,
      duration: durationLabel,
      game: gameName,
    });
  let modal: { Close: () => void } | undefined;
  modal = show(
    <ConfirmModal
      strTitle={t("playtimeScreens.deleteSessionTitle")}
      strDescription={description}
      strOKButtonText={t("playtimeScreens.deleteAction")}
      strCancelButtonText={t("editor.artwork.cancelAction")}
      bDestructiveWarning
      {...{ focusButton: "secondary" }}
      onOK={async () => {
        try {
          await deleteSession(sessionId);
          await playtimeController.refreshOverview();
          modal?.Close();
          await onDeleted();
        } catch (cause) {
          onError?.(translateBackendError(cause));
        }
      }}
      onCancel={() => modal?.Close()}
      onEscKeypress={() => modal?.Close()}
    />,
  );
}

/** Mirrors the backend's MAX_SESSION_SECONDS so an invalid draft never reaches it. */
const MAX_SESSION_SECONDS = 7 * 24 * 60 * 60;

function formatSessionSummaryDuration(seconds: number, displayTime: PlaytimeDisplayTime): string {
  const total = Math.max(0, Math.floor(seconds));
  return formatPlaytimeDuration(total, {
    ...displayTime,
    showSeconds: displayTime.showSeconds || total % 60 !== 0,
  });
}

export type SessionEditModalProps = {
  gameName: string;
  session: PlaytimeSession;
  isRemote: boolean;
  displayTime: PlaytimeDisplayTime;
  onSaved: (replacedRemote: boolean, sessionId?: string) => void | Promise<void>;
  onDeleted: () => void | Promise<void>;
  closeModal?: () => void;
};

export function SessionEditModal({
  gameName,
  session,
  isRemote,
  displayTime,
  onSaved,
  onDeleted,
  closeModal,
}: SessionEditModalProps): JSX.Element {
  const t = useT();
  const showOwned = useOwnedModals();
  const initialParsed = parseSessionDateTime(session.date);
  const origSeconds = Math.max(1, Math.round(session.duration));
  const [datePart, setDatePart] = useState(initialParsed.datePart);
  const [timePart, setTimePart] = useState(initialParsed.timePart);
  const [draftSeconds, setDraftSeconds] = useState(origSeconds);
  const [exactMode, setExactMode] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const builtIso = buildSessionIso(datePart, timePart, initialParsed.secondsPart);
  const deltaSeconds = draftSeconds - origSeconds;
  const origIso = buildSessionIso(initialParsed.datePart, initialParsed.timePart, initialParsed.secondsPart);
  const rawDateTimeChanged = datePart !== initialParsed.datePart || timePart !== initialParsed.timePart;
  const changed = deltaSeconds !== 0 || rawDateTimeChanged || (builtIso !== null && builtIso !== origIso);
  const canSave = Boolean(session.sessionId && builtIso && draftSeconds > 0 && changed && !busy);
  const handleSave = async () => {
    if (!session.sessionId || !builtIso || !canSave) {
      if (!builtIso) setError(t("playtimeScreens.invalidDateTime"));
      return;
    }
    if (draftSeconds > MAX_SESSION_SECONDS) {
      setError(t("playtimeScreens.invalidTime"));
      return;
    }
    setBusy(true);
    setError("");
    try {
      const result = await updateSession({
        session_id: session.sessionId,
        date_time: builtIso,
        duration: draftSeconds,
      });
      await playtimeController.refreshOverview();
      closeModal?.();
      await onSaved(Boolean(result?.replacedRemote), result?.sessionId);
    } catch (cause) {
      setError(translateBackendError(cause));
      setBusy(false);
    }
  };

  const handleReset = () => {
    setDatePart(initialParsed.datePart);
    setTimePart(initialParsed.timePart);
    setDraftSeconds(origSeconds);
    setError("");
  };

  const handleDelete = () => {
    confirmDeletePlaytimeSession({
      session,
      gameName,
      isRemote,
      displayTime,
      t,
      onDeleted: async () => {
        closeModal?.();
        await onDeleted();
      },
      onError: (msg) => setError(msg),
      show: showOwned,
    });
  };

  const deltaText = deltaSeconds === 0
    ? (changed ? t("playtimeScreens.timeMoved") : t("playtimeScreens.noChange"))
    : `${deltaSeconds > 0 ? "+" : "−"}${formatSessionSummaryDuration(Math.abs(deltaSeconds), displayTime)}`;

  return (
    <ConfirmModal
      strTitle={`${t("playtimeScreens.editSessionTitle")} · ${gameName}`}
      strOKButtonText={t("playtimeScreens.saveSessionAction")}
      strCancelButtonText={t("editor.artwork.cancelAction")}
      bOKDisabled={!canSave}
      bCancelDisabled={busy}
      onOK={() => { void handleSave(); }}
      onCancel={() => closeModal?.()}
      onEscKeypress={() => closeModal?.()}
    >
      <style>{playtimeReportsCss}</style>
      <PlayTimeScrollPanel flow-children="column" style={MODAL_SCROLL_STYLE}>
        <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          <div className={`${playtimeReportsClass}__modal-subtitle`} style={{ marginBottom: 0 }}>
            {isRemote ? t("playtimeScreens.editSessionRemoteNotice") : t("playtimeScreens.sessionsSyncNotice")}
          </div>

          <DialogControlsSection style={{ marginTop: 0 }}>
            <div className={`${playtimeReportsClass}__adj-summary`}>
              <div>
                <div className={`${playtimeReportsClass}__adj-summary-label`}>
                  {t("playtimeScreens.originalDuration")}
                </div>
                <div className={`${playtimeReportsClass}__adj-summary-value`}>
                  {formatSessionSummaryDuration(origSeconds, displayTime)}
                </div>
              </div>
              <div
                className={`${playtimeReportsClass}__adj-summary-delta${deltaSeconds > 0 ? " is-positive" : deltaSeconds < 0 ? " is-negative" : ""}`}
              >
                {deltaText}
              </div>
              <div className={`${playtimeReportsClass}__adj-summary-right`}>
                <div className={`${playtimeReportsClass}__adj-summary-label`}>
                  {t("playtimeScreens.newDuration")}
                </div>
                <div className={`${playtimeReportsClass}__adj-summary-value`}>
                  {formatSessionSummaryDuration(draftSeconds, displayTime)}
                </div>
              </div>
            </div>
          </DialogControlsSection>

          <DialogControlsSection>
            <SettingsSectionHeader>{t("playtimeScreens.dateAndStartHeading")}</SettingsSectionHeader>
            <Focusable flow-children="row" className={`${playtimeReportsClass}__session-fields`}>
              <TextField
                label={t("playtimeScreens.sessionDateLabel")}
                description={t("playtimeScreens.sessionDateHint")}
                disabled={busy}
                value={datePart}
                onChange={(event) => { setDatePart(event.currentTarget.value); setError(""); }}
              />
              <TextField
                label={t("playtimeScreens.sessionStartTimeLabel")}
                description={t("playtimeScreens.sessionStartTimeHint")}
                disabled={busy}
                value={timePart}
                onChange={(event) => { setTimePart(event.currentTarget.value); setError(""); }}
              />
            </Focusable>

            <Field focusable={false} bottomSeparator="none">
              <div style={{ fontSize: 13, color: builtIso ? "#dcdedf" : "#ff9c9c" }}>
                {builtIso
                  ? t("playtimeScreens.sessionWindowPreview", { window: formatSessionWindowLabel(builtIso, draftSeconds) })
                  : t("playtimeScreens.invalidDateTime")}
              </div>
            </Field>
          </DialogControlsSection>

          <DialogControlsSection>
            <DurationControls
              seconds={draftSeconds}
              onChange={(next) => {
                setDraftSeconds((current) => Math.min(MAX_SESSION_SECONDS, typeof next === "function" ? next(current) : next));
                setError("");
              }}
              minSeconds={1}
              nudgeAttribute="data-session-nudge"
              exact={exactMode}
              showSectionHeaders
              disabled={busy}
            />
          </DialogControlsSection>

          <DialogControlsSection>
            <SettingsSectionHeader>{t("playtimeScreens.sessionActionsHeading")}</SettingsSectionHeader>
            <ToggleField
              {...{ "data-session-action": "toggle-exact" }}
              label={t("playtimeScreens.typeExactTime")}
              description={t("playtimeScreens.typeExactTimeHint")}
              checked={exactMode}
              disabled={busy}
              onChange={(checked) => setExactMode(checked)}
            />
            <ButtonItem
              {...{ "data-session-action": "reset" }}
              layout="inline"
              label={t("playtimeScreens.resetAction")}
              description={t("playtimeScreens.resetSessionHint")}
              disabled={!changed || busy}
              onClick={handleReset}
            >
              {t("playtimeScreens.resetAction")}
            </ButtonItem>
            {session.sessionId ? (
              <div className={`${playtimeReportsClass}__adj-danger-field`}>
                <ButtonItem
                  {...{ "data-session-action": "delete" }}
                  layout="inline"
                  label={t("playtimeScreens.deleteAction")}
                  description={t("playtimeScreens.deleteSessionHint")}
                  disabled={busy}
                  onClick={handleDelete}
                >
                  {t("playtimeScreens.deleteAction")}
                </ButtonItem>
              </div>
            ) : null}
          </DialogControlsSection>

          {error ? (
            <Field focusable={false} childrenLayout="below" bottomSeparator="none">
              <div style={inlineStatusStyle("error")}>{error}</div>
            </Field>
          ) : null}
        </div>
      </PlayTimeScrollPanel>
    </ConfirmModal>
  );
}
