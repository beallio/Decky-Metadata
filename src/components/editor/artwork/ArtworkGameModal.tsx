import {
  DialogButton,
  DialogControlsSection,
  Field,
  Focusable,
  ModalRoot,
  TextField,
} from "@decky/ui";
import { SettingsSectionHeader } from "../../SettingsSectionHeader";
import { useRef, useState } from "react";
import { clearSgdbGameOverride, setSgdbGameOverride, sgdbSearchGames } from "../../../backend";
import { translateBackendError, useT } from "../../../i18n";
import { toastError, toastSuccess } from "../../../toast";
import type { SgdbGame } from "../../../types";
import { artworkBrowserClass } from "./artworkStyles";

export type ArtworkGameModalProps = {
  appId: number;
  gameName: string;
  currentGame: SgdbGame | null;
  isOverride: boolean;
  onGameChanged: (game: SgdbGame | null, isOverride: boolean) => void;
  closeModal?: () => void;
};

export function ArtworkGameModal({
  appId,
  gameName,
  currentGame,
  isOverride,
  onGameChanged,
  closeModal,
}: ArtworkGameModalProps) {
  const t = useT();
  const [searchQuery, setSearchQuery] = useState(currentGame?.name ?? gameName);
  const [searching, setSearching] = useState(false);
  const [searchResults, setSearchResults] = useState<SgdbGame[] | null>(null);
  const [searchError, setSearchError] = useState("");
  const searchSeqRef = useRef(0);
  const savingRef = useRef(false);
  const [saving, setSaving] = useState(false);

  const runSearch = async () => {
    const trimmed = searchQuery.trim();
    if (!trimmed) return;
    const seq = ++searchSeqRef.current;
    setSearching(true);
    setSearchResults(null);
    setSearchError("");
    try {
      const results = await sgdbSearchGames(trimmed);
      if (seq === searchSeqRef.current) setSearchResults(results);
    } catch (error) {
      if (seq === searchSeqRef.current) setSearchError(translateBackendError(error));
    } finally {
      if (seq === searchSeqRef.current) setSearching(false);
    }
  };

  const selectGame = async (game: SgdbGame) => {
    if (saving || savingRef.current) return;
    savingRef.current = true;
    setSaving(true);
    try {
      await setSgdbGameOverride(appId, game.id, game.name);
      onGameChanged({ ...game, source: "override" }, true);
      toastSuccess(
        t("artwork.toast.appliedTitle"),
        t("editor.artwork.gameChangedBody", { game: game.name }),
      );
      closeModal?.();
    } catch (error) {
      toastError(t("artwork.toast.failedTitle"), translateBackendError(error));
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  const resetGameOverride = async () => {
    if (saving || savingRef.current) return;
    savingRef.current = true;
    setSaving(true);
    try {
      await clearSgdbGameOverride(appId);
      onGameChanged(null, false);
      closeModal?.();
    } catch (error) {
      toastError(t("artwork.toast.failedTitle"), translateBackendError(error));
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  return (
    <ModalRoot onCancel={closeModal} onEscKeypress={closeModal}>
      <div style={{ display: "flex", flexDirection: "column", gap: 12, maxHeight: "75vh", overflowY: "auto" }}>
        <div>
          <div style={{ fontSize: 24, fontWeight: 700, color: "#ffffff" }}>{t("editor.artwork.gameModalTitle")}</div>
          <div>{t("editor.artwork.gameModalDescription", { game: currentGame?.name ?? gameName })}</div>
        </div>
        <DialogControlsSection>
          <Field
            label={t("editor.artwork.searchGameLabel")}
            description={currentGame
              ? t("editor.artwork.currentGameDesc", {
                  game: currentGame.name,
                  source: isOverride ? t("editor.artwork.sourceOverride") : t("editor.artwork.sourceAuto"),
                })
              : t("editor.artwork.noGameMatched")}
            childrenLayout="below"
            childrenContainerWidth="max"
          >
            <Focusable flow-children="horizontal" style={{ display: "flex", gap: 8, alignItems: "center", width: "100%" }}>
              <div style={{ flex: "1 1 auto" }}>
                <TextField value={searchQuery} onChange={(event) => setSearchQuery(event.target.value)} />
              </div>
              <DialogButton
                className={`${artworkBrowserClass}__action-btn`}
                disabled={searching || saving || !searchQuery.trim()}
                onClick={() => void runSearch()}
              >
                {searching ? t("editor.searching") : t("editor.search")}
              </DialogButton>
              {isOverride ? (
                <DialogButton
                  className={`${artworkBrowserClass}__action-btn`}
                  disabled={saving}
                  onClick={() => void resetGameOverride()}
                >
                  {t("editor.artwork.resetGameButton")}
                </DialogButton>
              ) : null}
            </Focusable>
          </Field>
          {searchError ? <Field focusable={false} description={searchError} bottomSeparator="none" /> : null}
          {searchResults !== null ? (
            <>
              <SettingsSectionHeader>{t("editor.artwork.resultsHeading")}</SettingsSectionHeader>
              {searchResults.length === 0 ? (
                <Field focusable={false} description={t("editor.artwork.noSearchResults")} bottomSeparator="none" />
              ) : searchResults.slice(0, 8).map((game) => (
                <Field
                  key={game.id}
                  label={game.name}
                  description={t("editor.artwork.sgdbIdLabel", { id: game.id })}
                  focusable={true}
                  highlightOnFocus={true}
                  disabled={saving}
                  onActivate={() => void selectGame(game)}
                  onClick={() => void selectGame(game)}
                />
              ))}
            </>
          ) : null}
        </DialogControlsSection>
      </div>
    </ModalRoot>
  );
}
