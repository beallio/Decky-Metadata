import {
  DialogButton,
  Field,
  Focusable,
  GamepadButton,
  Menu,
  MenuItem,
  NavEntryPositionPreferences,
  showContextMenu,
  showModal,
} from "@decky/ui";
import type { GamepadEvent } from "@decky/ui";
import { SteamActionButton, SteamActionGlyph } from "../../steam/steamGlyph";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ARTWORK_TAB_ORDER,
  artworkController,
  defaultSlotFilter,
} from "../../artwork/controller";
import {
  getGameArtworkState,
  sgdbListAssets,
  sgdbResolveGame,
} from "../../backend";
import { translateBackendError, useT } from "../../i18n";
import { toastError, toastSuccess } from "../../toast";
import { nativeFocusedElement, takeNativeFocus } from "../../steam/nativeFocus";
import { colors } from "../../tokens";
import type {
  ArtworkSettings,
  ArtworkSlot,
  ArtworkTabId,
  GameArtworkState,
  SgdbAsset,
  SgdbGame,
  SgdbSlotFilter,
} from "../../types";
import { ArtworkCropModal } from "./artwork/ArtworkCropModal";
import { canCropArtworkCard, isCroppableArtworkSlot } from "./artwork/artworkCropMath";
import { ArtworkDetailsModal } from "./artwork/ArtworkDetailsModal";
import { ArtworkFilterModal } from "./artwork/ArtworkFilterModal";
import { ArtworkGameModal } from "./artwork/ArtworkGameModal";
import { ArtworkManageTab } from "./artwork/ArtworkManageTab";
import {
  artworkBrowserClass,
  artworkBrowserCss,
  SLOT_ASPECT_RATIO,
  SLOT_GRID_MIN_WIDTH,
} from "./artwork/artworkStyles";

export type ArtworkEditorPageProps = {
  appId: number;
  gameName: string;
  isSteamGame?: boolean;
  savedSteamAppId: number | null;
  unsavedSteamAppId: number | null;
  entryBusy: boolean;
  onGoToSteamMatch: () => void;
  onSaveMatch: () => void;
  onOpenArtworkSettings?: () => void;
};

export function computeVisibleArtworkTabs(settings: ArtworkSettings): ArtworkTabId[] {
  const hidden = new Set<ArtworkTabId>(settings.hiddenTabs ?? []);
  const ordered = (settings.tabOrder?.length ? settings.tabOrder : ARTWORK_TAB_ORDER).filter(
    (tab) => tab === "manage" || !hidden.has(tab),
  );
  if (!ordered.includes("manage")) ordered.push("manage");
  return ordered;
}

export function resolveInitialArtworkTab(settings: ArtworkSettings): ArtworkTabId {
  const visible = computeVisibleArtworkTabs(settings);
  if (settings.defaultTab && visible.includes(settings.defaultTab)) {
    return settings.defaultTab;
  }
  return visible[0] ?? "manage";
}

export function countActiveSlotFilters(slot: ArtworkSlot, filter: SgdbSlotFilter): number {
  const defaults = defaultSlotFilter(slot);
  let diffs = 0;
  if (filter.dimensions.join(",") !== defaults.dimensions.join(",")) diffs += 1;
  if (filter.styles.length > 0) diffs += 1;
  if (filter.mimes.length > 0) diffs += 1;
  if (filter.types.join(",") !== defaults.types.join(",")) diffs += 1;
  if (filter.nsfw !== defaults.nsfw) diffs += 1;
  if (filter.humor !== defaults.humor) diffs += 1;
  if (filter.epilepsy !== defaults.epilepsy) diffs += 1;
  return diffs;
}

const tabLabelKey = (tab: ArtworkTabId): string =>
  tab === "manage" ? "editor.artwork.tab.manage" : `qam.artwork.slot.${tab}.label`;

const slotLabelKey = (slot: ArtworkSlot): string => `qam.artwork.slot.${slot}.label`;
const notesIcon = (
  <svg viewBox="0 0 20 20" width="20" height="20" fill="none">
    <path d="M5 2.5h7l3 3v12H5z" stroke="white" strokeWidth="1.5" />
    <path d="M12 2.5v3h3M7.5 9h5M7.5 12h5M7.5 15h3.5" stroke="white" strokeWidth="1.3" />
  </svg>
);

const STICKY_VARS = [
  "--dm-artwork-pad",
  "--dm-artwork-pad-l",
  "--dm-artwork-pad-r",
  "--dm-artwork-tabs-top",
  "--dm-artwork-band-h",
  "--dm-artwork-bg",
];
const STICKY_SCROLLER_ATTRS = [
  "data-dm-artwork-header-style",
  "data-dm-artwork-scrolled",
];

const isOpaqueColor = (color: string): boolean => {
  const trimmed = color.trim();
  if (!trimmed || trimmed === "transparent") return false;
  const rgbaMatch = trimmed.match(/^rgba\(\s*[^,]+,\s*[^,]+,\s*[^,]+,\s*([0-9.]+%?)\s*\)$/i);
  if (rgbaMatch) {
    const raw = rgbaMatch[1];
    const alpha = raw.endsWith("%") ? parseFloat(raw) / 100 : parseFloat(raw);
    return Number.isFinite(alpha) && alpha >= 1;
  }
  const slashMatch = trimmed.match(/\/\s*([0-9.]+%?)\s*\)$/);
  if (slashMatch) {
    const raw = slashMatch[1];
    const alpha = raw.endsWith("%") ? parseFloat(raw) / 100 : parseFloat(raw);
    return Number.isFinite(alpha) && alpha >= 1;
  }
  return true;
};

// Pins Steam's page header (the DialogHeader before our DialogBody) and the tab strip inside the page's
// scroll container. Returns a cleanup that restores the shared scroller and header.
// shortcut: measured once on mount; re-measure on window resize if docked layouts change the header size.
export function pinArtworkHeader(
  browser: HTMLElement,
  translucentHeader = false,
): () => void {
  const view = browser.ownerDocument.defaultView;
  const tabs = browser.querySelector<HTMLElement>(`.${artworkBrowserClass}__tabs`);
  // No instanceof: the page lives in Big Picture's window, not the plugin's SharedJSContext window.
  const previous = browser.parentElement?.previousElementSibling as HTMLElement | null | undefined;
  const header = previous?.classList.contains("DialogHeader") ? previous : null;
  let found = browser.parentElement;
  while (found && view && !/(auto|scroll)/.test(view.getComputedStyle(found).overflowY)) {
    found = found.parentElement;
  }
  if (!view || !tabs || !found) return () => undefined;
  const scroller = found;
  let bg = "";
  for (let el: HTMLElement | null = scroller; el && !bg; el = el.parentElement) {
    const color = view.getComputedStyle(el).backgroundColor;
    if (isOpaqueColor(color)) bg = color;
  }
  const scrollerStyle = view.getComputedStyle(scroller);
  const rawPadTop = parseFloat(scrollerStyle.paddingTop) || 0;
  const padLeft = parseFloat(scrollerStyle.paddingLeft) || 0;
  const padRight = parseFloat(scrollerStyle.paddingRight) || 0;
  const tabList = browser.querySelector<HTMLElement>(`.${artworkBrowserClass}__tab-list`);
  const tabPadTop = !header && tabList ? parseFloat(view.getComputedStyle(tabList).paddingTop) || 0 : 0;
  // Without DialogHeader, offset the scroller's top padding by the tab strip's inner top padding so
  // the pills and L1/R1 bumpers sit right where the Artwork title used to be.
  const padTop = !header && tabPadTop > 0 ? Math.max(0, rawPadTop - tabPadTop) : rawPadTop;
  if (!header && tabPadTop > 0) {
    scroller.style.paddingTop = `${padTop}px`;
  }
  // Use untransformed layout metrics (`offsetHeight`, `getComputedStyle`) rather than
  // `getBoundingClientRect()`, which is scaled by Steam's route-enter `scale(0.95)` transition.
  const headerGap = header ? parseFloat(view.getComputedStyle(header).marginBottom) || 0 : 0;
  const tabsOffset = header ? header.offsetHeight + headerGap : 0;
  const bandHeight = tabsOffset + tabs.offsetHeight;
  scroller.style.setProperty("--dm-artwork-pad", `${padTop}px`);
  scroller.style.setProperty("--dm-artwork-pad-l", `${padLeft}px`);
  scroller.style.setProperty("--dm-artwork-pad-r", `${padRight}px`);
  // Sticky `top` counts from below the scroller's padding; scroll-padding counts from its edge.
  scroller.style.setProperty("--dm-artwork-tabs-top", `${tabsOffset}px`);
  scroller.style.setProperty("--dm-artwork-band-h", `${bandHeight}px`);
  scroller.style.setProperty("--dm-artwork-bg", bg || "#1a1c21");
  // Focus moves scroll items into view below the pinned strip rather than under it; 28 px clears
  // the focused card's 1.08x scale-up, outline + offset, and visual breathing room.
  scroller.style.scrollPaddingTop = `${padTop + bandHeight + 28}px`;
  scroller.setAttribute("data-dm-artwork-header-style", translucentHeader ? "translucent" : "solid");
  if (header) {
    browser.removeAttribute("data-dm-artwork-no-header");
    header.setAttribute("data-dm-artwork-sticky-header", "");
  } else {
    browser.setAttribute("data-dm-artwork-no-header", "");
  }
  const syncScrolled = () => {
    if (scroller.scrollTop > 0) scroller.setAttribute("data-dm-artwork-scrolled", "");
    else scroller.removeAttribute("data-dm-artwork-scrolled");
  };
  syncScrolled();
  scroller.addEventListener("scroll", syncScrolled, { passive: true });
  return () => {
    scroller.removeEventListener("scroll", syncScrolled);
    for (const name of STICKY_VARS) scroller.style.removeProperty(name);
    for (const attr of STICKY_SCROLLER_ATTRS) scroller.removeAttribute(attr);
    if (!header && tabPadTop > 0) scroller.style.paddingTop = "";
    scroller.style.scrollPaddingTop = "";
    browser.removeAttribute("data-dm-artwork-no-header");
    header?.removeAttribute("data-dm-artwork-sticky-header");
  };
}

export function ArtworkEditorPage({
  appId,
  gameName,
  isSteamGame = false,
  savedSteamAppId,
  unsavedSteamAppId,
  entryBusy,
  onGoToSteamMatch,
  onSaveMatch,
  onOpenArtworkSettings,
}: ArtworkEditorPageProps) {
  const t = useT();
  const [snapshot, setSnapshot] = useState(() => artworkController.getSnapshot());
  const visibleTabs = useMemo(
    () => computeVisibleArtworkTabs(snapshot.settings),
    [snapshot.settings],
  );
  const [activeTab, setActiveTab] = useState<ArtworkTabId>(() =>
    resolveInitialArtworkTab(artworkController.getSnapshot().settings),
  );
  const [artworkState, setArtworkState] = useState<GameArtworkState | null>(null);
  const [sgdbGame, setSgdbGame] = useState<SgdbGame | null>(null);
  const [sgdbIsOverride, setSgdbIsOverride] = useState(false);
  const [resolvingGame, setResolvingGame] = useState(true);
  const [missingKey, setMissingKey] = useState(false);
  const [assets, setAssets] = useState<SgdbAsset[]>([]);
  const [page, setPage] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [loadingAssets, setLoadingAssets] = useState(false);
  const [assetError, setAssetError] = useState("");
  const [officialOnly, setOfficialOnly] = useState(false);
  const [actionBusy, setActionBusy] = useState(false);
  const [gameReloadTick, setGameReloadTick] = useState(0);
  const [appendingAssets, setAppendingAssets] = useState(false);
  const [officialImageSize, setOfficialImageSize] = useState<{
    url: string;
    width: number;
    height: number;
  } | null>(null);
  const [appendError, setAppendError] = useState(false);
  const requestSeqRef = useRef(0);
  const browserRef = useRef<HTMLDivElement | null>(null);
  // Entry focus waits on the active tab until the first card or notice action is available.
  const cardFocusPendingRef = useRef(true);
  const stateSeqRef = useRef(0);
  // Set when a manual tab switch replaces the content that held focus.
  const tabRefocusRef = useRef(false);
  // L1/R1 can fire twice before a re-render; read the latest tab, not the render's closure.
  const activeTabRef = useRef(activeTab);
  activeTabRef.current = activeTab;
  // Bumped by every new focus intent (L1/R1, touch, D-pad on the tabs) so older delayed retries stop.
  const focusIntentRef = useRef(0);

  useEffect(() => {
    const unsub = artworkController.subscribe(() => setSnapshot(artworkController.getSnapshot()));
    void artworkController.ensureSettingsLoaded();
    return unsub;
  }, []);

  // Keep active tab valid when user changes tab visibility in settings.
  useEffect(() => {
    if (!visibleTabs.includes(activeTab)) {
      setActiveTab(resolveInitialArtworkTab(snapshot.settings));
    }
  }, [activeTab, snapshot.settings, visibleTabs]);

  // Reset to user's configured default tab when switching games.
  useEffect(() => {
    setActiveTab(resolveInitialArtworkTab(artworkController.getSnapshot().settings));
    cardFocusPendingRef.current = true;
    setSgdbGame(null);
    setSgdbIsOverride(false);
    setAssets([]);
    setPage(0);
    setHasMore(false);
    setResolvingGame(true);
    setAppendError(false);
    setOfficialOnly(false);
    setArtworkState(null);
  }, [appId]);

  const loadArtworkState = useCallback(async () => {
    // The page stays mounted across games; only the newest request may publish its result.
    const seq = ++stateSeqRef.current;
    try {
      const next = await getGameArtworkState(appId, savedSteamAppId);
      if (seq === stateSeqRef.current) setArtworkState(next);
    } catch {
      // Keep previous state on transient failure.
    }
  }, [appId, savedSteamAppId]);

  useEffect(() => {
    void loadArtworkState();
  }, [loadArtworkState, snapshot.revision]);

  // Resolve SteamGridDB game (persisted override -> Steam AppID -> name search).
  useEffect(() => {
    let cancelled = false;
    setResolvingGame(true);
    setMissingKey(false);
    setAssetError("");
    void sgdbResolveGame(appId, savedSteamAppId, gameName)
      .then((res) => {
        if (cancelled) return;
        setSgdbGame(res.game);
        setSgdbIsOverride(res.override);
      })
      .catch((error) => {
        if (cancelled) return;
        const raw = error instanceof Error ? error.message : String(error ?? "");
        if (raw.includes("sgdb_missing_api_key")) {
          setMissingKey(true);
          setSgdbGame(null);
          setSgdbIsOverride(false);
        } else {
          setAssetError(translateBackendError(error));
        }
      })
      .finally(() => {
        if (!cancelled) setResolvingGame(false);
      });
    return () => {
      cancelled = true;
    };
  }, [appId, savedSteamAppId, gameName, snapshot.settings.sgdbApiKey, gameReloadTick]);

  const activeSlot: ArtworkSlot | null = activeTab === "manage" ? null : activeTab;
  const slotFilter = activeSlot ? snapshot.settings.filters[activeSlot] ?? defaultSlotFilter(activeSlot) : null;
  const slotFilterKey = slotFilter ? JSON.stringify(slotFilter) : "";
  // Settings saves publish new objects; refetch only when the filter values change.
  const activeFilter: SgdbSlotFilter | null = useMemo(() => slotFilter, [activeSlot, slotFilterKey]);

  const fetchAssetsPage = useCallback(
    async (targetPage: number, append: boolean) => {
      if (!activeSlot || !activeFilter || !sgdbGame || officialOnly) return;
      const seq = ++requestSeqRef.current;
      setLoadingAssets(true);
      setAppendingAssets(append);
      // A new query replaces the old page error; a game-lookup error never reaches here (sgdbGame is set).
      if (!append) {
        setAppendError(false);
        setAssetError("");
      }
      // A new page set replaces the grid; drop the old slot's cards now so focus never sits on them.
      if (!append) setAssets([]);
      try {
        const result = await sgdbListAssets(sgdbGame.id, activeSlot, activeFilter, targetPage);
        if (seq !== requestSeqRef.current) return;
        setAssets((prev) => (append ? [...prev, ...result.items] : result.items));
        setPage(result.page);
        setHasMore(result.has_more);
      } catch (error) {
        if (seq !== requestSeqRef.current) return;
        const raw = error instanceof Error ? error.message : String(error ?? "");
        if (raw.includes("sgdb_missing_api_key")) {
          setMissingKey(true);
        } else {
          if (append) setAppendError(true);
          setAssetError(translateBackendError(error));
        }
        if (!append) {
          setAssets([]);
          setHasMore(false);
        }
      } finally {
        if (seq === requestSeqRef.current) {
          setLoadingAssets(false);
          setAppendingAssets(false);
        }
      }
    },
    [activeSlot, activeFilter, sgdbGame, officialOnly],
  );

  useEffect(() => {
    if (!activeSlot || !sgdbGame || missingKey || officialOnly) {
      if (officialOnly || missingKey) setAssetError("");
      // Drop any in-flight page so it cannot land on this game or this mode.
      requestSeqRef.current += 1;
      setLoadingAssets(false);
      setAppendingAssets(false);
      if (sgdbGame) setAssetError("");
      setAssets([]);
      setHasMore(false);
      return;
    }
    void fetchAssetsPage(0, false);
  }, [activeSlot, sgdbGame, activeFilter, missingKey, officialOnly, fetchAssetsPage]);

  // Switching tabs replaces the content under the cursor. Remember to put focus back into the new tab.
  const noteManualTabChange = (tab: ArtworkTabId) => {
    cardFocusPendingRef.current = false;
    focusIntentRef.current += 1;
    const browser = browserRef.current;
    const focused = browser ? nativeFocusedElement() ?? browser.ownerDocument.activeElement : null;
    tabRefocusRef.current = Boolean(browser && focused && browser.contains(focused));
    // Move focus off the card that is about to unmount; focusEntry re-checks after the render.
    // While parking focus on a tab during an L1/R1 handoff, suppress the white tab highlight so
    // tabs waiting on SteamGridDB or Steam's nav tree do not flash white before focus lands in the tab.
    if (tabRefocusRef.current) {
      browser?.setAttribute?.("data-artwork-tab-handoff", "");
      takeNativeFocus(browser?.querySelector(`[data-artwork-tab="${tab}"]`) ?? null);
    } else {
      browser?.removeAttribute?.("data-artwork-tab-handoff");
    }
    requestSeqRef.current += 1;
    setAssets([]);
    setHasMore(false);
    setLoadingAssets(
      tab !== "manage" && Boolean(sgdbGame) && !missingKey && !officialOnly,
    );
    setAppendingAssets(false);
    setAppendError(false);
  };

  const cycleTab = useCallback(
    (delta: number) => {
      if (visibleTabs.length <= 1) return;
      const index = visibleTabs.indexOf(activeTabRef.current);
      const next = visibleTabs[(index + delta + visibleTabs.length) % visibleTabs.length];
      activeTabRef.current = next;
      noteManualTabChange(next);
      setActiveTab(next);
    },
    [visibleTabs],
  );

  const selectTab = (tab: ArtworkTabId) => {
    if (tab !== activeTabRef.current) {
      activeTabRef.current = tab;
      noteManualTabChange(tab);
    }
    setActiveTab(tab);
  };

  // D-pad focus changes the slot immediately without moving focus away from its tab.
  // Compare with the latest tab: an L1/R1 switch parks focus on the new tab before re-rendering.
  const focusTab = (tab: ArtworkTabId) => {
    if (tab === activeTabRef.current) return;
    browserRef.current?.removeAttribute?.("data-artwork-tab-handoff");
    activeTabRef.current = tab;
    cardFocusPendingRef.current = false;
    focusIntentRef.current += 1;
    tabRefocusRef.current = false;
    requestSeqRef.current += 1;
    setAssets([]);
    setHasMore(false);
    setLoadingAssets(
      tab !== "manage" && Boolean(sgdbGame) && !missingKey && !officialOnly,
    );
    setAppendingAssets(false);
    setAppendError(false);
    setActiveTab(tab);
  };

  const busy = entryBusy || snapshot.busy || actionBusy;
  const hasUnsavedSteamMatch = !isSteamGame && unsavedSteamAppId !== savedSteamAppId;

  const applySgdb = async (slot: ArtworkSlot, asset: SgdbAsset) => {
    if (busy) return;
    setActionBusy(true);
    try {
      await artworkController.applySgdbAsset(appId, slot, asset.id, asset.url);
      toastSuccess(
        t("artwork.toast.appliedTitle"),
        t("editor.artwork.appliedSlotBody", { slot: t(slotLabelKey(slot)), game: gameName }),
      );
    } catch (error) {
      toastError(t("artwork.toast.failedTitle"), translateBackendError(error));
    } finally {
      setActionBusy(false);
    }
  };

  const applyOfficial = async (slot: ArtworkSlot) => {
    if (busy || savedSteamAppId === null) return;
    setActionBusy(true);
    try {
      await artworkController.applySingleSlot(appId, savedSteamAppId, slot);
      toastSuccess(
        t("artwork.toast.appliedTitle"),
        t("editor.artwork.appliedSlotBody", { slot: t(slotLabelKey(slot)), game: gameName }),
      );
    } catch (error) {
      toastError(t("artwork.toast.failedTitle"), translateBackendError(error));
    } finally {
      setActionBusy(false);
    }
  };

  const openFilterModal = () => {
    if (!activeSlot || !activeFilter) return;
    showModal(
      <ArtworkFilterModal
        slot={activeSlot}
        initialFilter={activeFilter}
        officialAvailable={savedSteamAppId !== null}
        initialOfficialOnly={officialOnly}
        onApply={async (filter, nextOfficialOnly) => {
          const saved = await artworkController.updateSlotFilter(activeSlot, filter);
          if (!saved) toastError(t("artwork.toast.failedTitle"), artworkController.getSnapshot().settingsError);
          else setOfficialOnly(nextOfficialOnly);
          return saved;
        }}
      />,
    );
  };

  const handleGameChanged = (game: SgdbGame | null, isOverride: boolean) => {
    if (game) {
      setSgdbGame(game);
      setSgdbIsOverride(isOverride);
    } else {
      setSgdbIsOverride(false);
      setGameReloadTick((tick) => tick + 1);
    }
  };

  const openGameModal = () => {
    showModal(
      <ArtworkGameModal
        appId={appId}
        gameName={gameName}
        currentGame={sgdbGame}
        isOverride={sgdbIsOverride}
        onGameChanged={handleGameChanged}
      />,
    );
  };

  const openDetailsModal = (slot: ArtworkSlot, asset: SgdbAsset) => {
    showModal(
      <ArtworkDetailsModal
        slot={slot}
        asset={asset}
        applying={busy}
        onApply={() => void applySgdb(slot, asset)}
      />,
    );
  };

  const openCropModal = (slot: ArtworkSlot, asset: SgdbAsset | null) => {
    if (busy || !isCroppableArtworkSlot(slot) || asset?.animated) return;
    const source = asset
      ? ({ kind: "sgdb", asset } as const)
      : savedSteamAppId !== null
        ? ({ kind: "official", steamAppId: savedSteamAppId } as const)
        : null;
    if (!source) return;
    const logoSlot = artworkState?.slots.logo;
    // Match ArtworkManageTab: official logo applies only to a Steam game with no custom logo file.
    const logoPreviewUrl =
      logoSlot?.preview_data_url ??
      (isSteamGame && !logoSlot?.present ? logoSlot?.steam_url ?? null : null);
    showModal(
      <ArtworkCropModal
        appId={appId}
        slot={slot}
        source={source}
        logoPreviewUrl={logoPreviewUrl}
        onApplied={() =>
          toastSuccess(
            t("artwork.toast.appliedTitle"),
            t("editor.artwork.appliedSlotBody", { slot: t(slotLabelKey(slot)), game: gameName }),
          )
        }
      />,
    );
  };

  const openCardMenu = (
    slot: ArtworkSlot,
    asset: SgdbAsset | null,
    target: EventTarget | null,
  ) => {
    const title = asset
      ? t("editor.artwork.menuTitleCommunity", {
          slot: t(slotLabelKey(slot)),
          author: asset.author.name || t("editor.artwork.unknownAuthor"),
        })
      : t("editor.artwork.menuTitleOfficial", { slot: t(slotLabelKey(slot)) });
    const showCrop = canCropArtworkCard(slot, asset);
    showContextMenu(
      <Menu label={title}>
        <MenuItem
          tone="emphasis"
          onSelected={() => {
            if (asset) void applySgdb(slot, asset);
            else void applyOfficial(slot);
          }}
        >
          {t("editor.artwork.menuApply")}
        </MenuItem>
        {showCrop ? (
          <MenuItem onSelected={() => openCropModal(slot, asset)}>
            {t("editor.artwork.menuCropAndFit")}
          </MenuItem>
        ) : null}
        {asset ? (
          <MenuItem onSelected={() => openDetailsModal(slot, asset)}>
            {t("editor.artwork.menuViewDetails")}
          </MenuItem>
        ) : null}
        <MenuItem onSelected={openFilterModal}>{t("editor.artwork.menuFilter")}</MenuItem>
        <MenuItem onSelected={openGameModal}>{t("editor.artwork.menuChangeGame")}</MenuItem>
        {savedSteamAppId !== null ? (
          <MenuItem onSelected={() => setOfficialOnly((previous) => !previous)}>
            {t(officialOnly ? "editor.artwork.showAllSources" : "editor.artwork.officialOnlyButton")}
          </MenuItem>
        ) : null}
      </Menu>,
      target ?? window,
    );
  };

  const handleBrowserButtonDown = (evt: GamepadEvent) => {
    const button = evt.detail.button;
    if (button === GamepadButton.BUMPER_LEFT) {
      cycleTab(-1);
    } else if (button === GamepadButton.BUMPER_RIGHT) {
      cycleTab(1);
    }
  };

  const maybeFetchNextPage = (evt: GamepadEvent) => {
    if (!hasMore || loadingAssets || appendError) return;
    const card = evt.currentTarget as HTMLElement | null;
    if (!card) return;
    const grid = card.closest(`.${artworkBrowserClass}__grid`);
    if (!grid) return;
    const cards = Array.from(grid.querySelectorAll(`.${artworkBrowserClass}__card`));
    const columns =
      grid.ownerDocument.defaultView
        ?.getComputedStyle(grid)
        .gridTemplateColumns.trim()
        .split(/\s+/)
        .filter(Boolean).length ?? 0;
    const index = cards.indexOf(card);
    if (columns && index >= Math.floor((cards.length - 1) / columns) * columns) {
      void fetchAssetsPage(page + 1, true);
    }
  };

  const officialSlotState = activeSlot ? artworkState?.slots[activeSlot] ?? null : null;
  const showOfficialCard =
    activeSlot !== null &&
    savedSteamAppId !== null &&
    Boolean(officialSlotState?.available && officialSlotState?.steam_url);
  const applied = officialSlotState?.applied ?? null;
  const officialApplied =
    Boolean(showOfficialCard) &&
    ((applied?.source === "official" && applied.steam_appid === savedSteamAppId) ||
      (applied === null &&
        // Shortcuts (IDs >= 0x80000000) without custom art show Steam's placeholder, not Official art.
        appId < 0x80000000 &&
        officialSlotState?.present === false &&
        Boolean(officialSlotState.steam_url)));
  const appliedAssetId = applied?.source === "sgdb" ? applied.sgdb_id : null;
  const hasNotesLabel = t("editor.artwork.hasNotes");
  const badgeAppliedLabel = t("editor.artwork.badgeApplied");
  const appliedAssetLoaded =
    appliedAssetId !== null && assets.some((asset) => asset.id === appliedAssetId);
  const currentArtworkNotInList =
    officialSlotState?.present === true &&
    !officialApplied &&
    !appliedAssetLoaded &&
    Boolean(sgdbGame) &&
    !resolvingGame &&
    !loadingAssets &&
    (appliedAssetId === null || !hasMore) &&
    !assetError &&
    !missingKey;
  const officialUrl = officialSlotState?.steam_url;
  const officialSizeLabel =
    officialImageSize &&
    officialImageSize.url === officialUrl &&
    officialImageSize.width > 0 &&
    officialImageSize.height > 0
      ? `${officialImageSize.width}x${officialImageSize.height}`
      : null;
  const activeFilterCount =
    activeSlot && activeFilter ? countActiveSlotFilters(activeSlot, activeFilter) : 0;
  const showAssetCards = !officialOnly && !missingKey && assets.length > 0;
  const hasArtworkCards = showOfficialCard || showAssetCards;
  const showEmptyNotice =
    !resolvingGame &&
    !loadingAssets &&
    !missingKey &&
    !assetError &&
    !showOfficialCard &&
    assets.length === 0;
  const noticeFocusTarget =
    !hasArtworkCards && hasUnsavedSteamMatch
      ? "match"
      : !hasArtworkCards && missingKey && onOpenArtworkSettings
        ? "settings"
        : showEmptyNotice
          ? sgdbGame
            ? "filter"
            : "game"
          : null;
  const focusActiveTab = activeSlot !== null && !hasArtworkCards && !noticeFocusTarget;

  // Where focus is now: on the active tab, nowhere (Steam dropped it, or only an ancestor such as the
  // page root holds DOM focus), or somewhere the user put it (leave that alone).
  const focusState = (browser: HTMLDivElement): "tab" | "nowhere" | "elsewhere" => {
    const focused = nativeFocusedElement() ?? browser.ownerDocument.activeElement;
    if (!focused || focused === browser.ownerDocument.body || focused.isConnected === false || focused.contains?.(browser)) {
      return "nowhere";
    }
    const activeTabElement = browser.querySelector(`[data-artwork-tab="${activeTabRef.current}"]`);
    return focused === activeTabElement || Boolean(activeTabElement?.contains?.(focused)) ? "tab" : "elsewhere";
  };

  const hasFocusedTab = (browser: HTMLDivElement): boolean =>
    Boolean(browser.querySelector?.("[data-artwork-tab].gpfocus"));

  const focusLandedOffTabs = (browser: HTMLDivElement): boolean => {
    if (hasFocusedTab(browser)) return false;
    const docQuery = browser.ownerDocument?.querySelector;
    if (typeof docQuery !== "function") return true;
    return Boolean(docQuery.call(browser.ownerDocument, ".gpfocus"));
  };

  // Steam clears focus a moment after the focused card unmounts, which undoes a focus move made in the
  // same tick; check again briefly and focus the current entry target while focus is lost or on the tab.
  const focusEntry = (selector: string) => {
    const browser = browserRef.current;
    if (!browser) return;
    const intent = focusIntentRef.current;
    let settled = false;
    const attempt = (first: boolean) => {
      if (settled || browserRef.current !== browser || focusIntentRef.current !== intent) return;
      const target = browser.querySelector(selector);
      if (!target || focusState(browser) === "elsewhere") {
        settled = true;
        if (focusLandedOffTabs(browser)) browser.removeAttribute?.("data-artwork-tab-handoff");
        return;
      }
      // Seen on the target after Steam's own clearing has run: done, so a later D-pad move up is kept.
      if (!first && nativeFocusedElement() === target) {
        settled = true;
        if (!target.hasAttribute?.("data-artwork-tab") && focusLandedOffTabs(browser)) {
          browser.removeAttribute?.("data-artwork-tab-handoff");
        }
        return;
      }
      const moved = takeNativeFocus(target);
      if (moved !== false && !target.hasAttribute?.("data-artwork-tab") && focusLandedOffTabs(browser)) {
        browser.removeAttribute?.("data-artwork-tab-handoff");
      }
    };
    attempt(true);
    for (const delay of [80, 250, 500]) setTimeout(() => attempt(false), delay);
  };

  // Keep the page title and tabs on screen while the grid or Manage list scrolls, as in Steam's library.
  useEffect(() => {
    const browser = browserRef.current;
    return browser ? pinArtworkHeader(browser, snapshot.settings.translucentHeader) : undefined;
  }, [snapshot.settings.translucentHeader]);

  useEffect(() => {
    if (!tabRefocusRef.current) return;
    tabRefocusRef.current = false;
    cardFocusPendingRef.current = activeSlot !== null;
    focusEntry("[data-artwork-initial-focus]");
  }, [activeTab]);

  useEffect(() => {
    if (!cardFocusPendingRef.current) return;
    if (activeSlot === null) {
      cardFocusPendingRef.current = false;
      return;
    }
    const browser = browserRef.current;
    if (!browser) return;
    if (hasArtworkCards) {
      cardFocusPendingRef.current = false;
      if (focusState(browser) === "elsewhere") {
        if (focusLandedOffTabs(browser)) browser.removeAttribute?.("data-artwork-tab-handoff");
        return;
      }
      focusEntry(`.${artworkBrowserClass}__grid [data-artwork-initial-focus]`);
    } else if (noticeFocusTarget) {
      cardFocusPendingRef.current = false;
      if (focusState(browser) === "elsewhere") {
        if (focusLandedOffTabs(browser)) browser.removeAttribute?.("data-artwork-tab-handoff");
        return;
      }
      focusEntry("[data-artwork-initial-focus]");
    } else if (!loadingAssets && !resolvingGame) {
      browser.removeAttribute?.("data-artwork-tab-handoff");
    }
  }, [activeSlot, activeTab, hasArtworkCards, noticeFocusTarget, loadingAssets, resolvingGame]);


  return (
    <Focusable
      ref={browserRef}
      className={artworkBrowserClass}
      onButtonDown={handleBrowserButtonDown}
      onSecondaryButton={activeSlot ? openFilterModal : undefined}
      onSecondaryActionDescription={activeSlot ? t("editor.artwork.filterActionHint") : undefined}
      onOptionsButton={activeSlot ? openGameModal : undefined}
      onOptionsActionDescription={activeSlot ? t("editor.artwork.changeGameActionHint") : undefined}
    >
      <style>{artworkBrowserCss}</style>

      <div className={`${artworkBrowserClass}__tabs`}>
        <span
          className={`${artworkBrowserClass}__bumper`}
          aria-label={t("editor.artwork.bumperLeft")}
          onClick={() => cycleTab(-1)}
        >
          <SteamActionGlyph button={SteamActionButton.LeftBumper} />
        </span>
        <Focusable
          flow-children="horizontal"
          className={`${artworkBrowserClass}__tab-list`}
          navEntryPreferPosition={NavEntryPositionPreferences.PREFERRED_CHILD}
        >
          {visibleTabs.map((tab) => (
            <Focusable
              key={tab}
              data-artwork-tab={tab}
              data-artwork-initial-focus={focusActiveTab && tab === activeTab ? "" : undefined}
              className={`${artworkBrowserClass}__tab${tab === activeTab ? " is-active" : ""}`}
              preferredFocus={tab === activeTab}
              noFocusRing
              onGamepadFocus={() => focusTab(tab)}
              onGamepadBlur={() => {
                requestAnimationFrame(() => {
                  const browser = browserRef.current;
                  if (browser && focusLandedOffTabs(browser)) {
                    browser.removeAttribute?.("data-artwork-tab-handoff");
                  }
                });
              }}
              onActivate={() => selectTab(tab)}
              onClick={() => selectTab(tab)}
            >
              {t(tabLabelKey(tab))}
            </Focusable>
          ))}
        </Focusable>
        <span
          className={`${artworkBrowserClass}__bumper`}
          aria-label={t("editor.artwork.bumperRight")}
          onClick={() => cycleTab(1)}
        >
          <SteamActionGlyph button={SteamActionButton.RightBumper} />
        </span>
      </div>

      {activeSlot !== null ? (
        <div className={`${artworkBrowserClass}__status`}>
          <span
            style={{
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
              minWidth: 0,
            }}
          >
            {officialOnly
              ? t("editor.artwork.sourceOfficial")
              : resolvingGame
                ? t("editor.artwork.resolvingGame")
                : `SteamGridDB · ${sgdbGame?.name ?? gameName}`}
          </span>
          {!officialOnly && !resolvingGame && sgdbIsOverride ? (
            <span className={`${artworkBrowserClass}__pill`}>
              {t("editor.artwork.sourceOverride")}
            </span>
          ) : null}
          {currentArtworkNotInList ? (
            <span className={`${artworkBrowserClass}__pill`}>
              {t("editor.artwork.currentNotInList")}
            </span>
          ) : null}
          {!officialOnly && !resolvingGame && activeFilterCount > 0 ? (
            <span className={`${artworkBrowserClass}__pill`}>
              {t("editor.artwork.filtersActiveCount", { count: activeFilterCount })}
            </span>
          ) : null}
        </div>
      ) : null}

      {activeSlot !== null ? (
        <>
          {hasUnsavedSteamMatch ? (
            <div className={`${artworkBrowserClass}__notice`}>
              <div style={{ fontSize: 13, color: colors.text }}>
                {t("editor.artwork.pendingMatchDescription")}
              </div>
              <Focusable flow-children="horizontal" style={{ display: "flex", gap: 8 }}>
                <DialogButton
                  className={`${artworkBrowserClass}__action-btn`}
                  data-artwork-initial-focus={noticeFocusTarget === "match" ? "" : undefined}
                  disabled={busy}
                  onClick={onSaveMatch}
                >
                  {t("editor.artwork.saveMatchAction")}
                </DialogButton>
              </Focusable>
            </div>
          ) : null}

          {/* Missing API key notice (Official Steam card still renders below when available) */}
          {missingKey ? (
            <div className={`${artworkBrowserClass}__notice`}>
              <div style={{ fontSize: 14, fontWeight: 600, color: colors.text }}>
                {t("editor.artwork.missingKeyTitle")}
              </div>
              <div style={{ fontSize: 13, color: colors.textSecondary }}>
                {t("editor.artwork.missingKeyDescription")}
              </div>
              {onOpenArtworkSettings ? (
                <Focusable flow-children="horizontal" style={{ display: "flex", gap: 8 }}>
                  <DialogButton
                    className={`${artworkBrowserClass}__action-btn`}
                    data-artwork-initial-focus={noticeFocusTarget === "settings" ? "" : undefined}
                    onClick={onOpenArtworkSettings}
                  >
                    {t("editor.artwork.openSettingsAction")}
                  </DialogButton>
                </Focusable>
              ) : null}
            </div>
          ) : null}

          {assetError ? (
            <Field
              focusable={false}
              description={<span style={{ color: colors.warning }}>{assetError}</span>}
              bottomSeparator="none"
            />
          ) : null}

          {hasArtworkCards ? (
            <Focusable
              className={`${artworkBrowserClass}__grid`}
              style={{
                gridTemplateColumns: `repeat(auto-fill, minmax(${SLOT_GRID_MIN_WIDTH[activeSlot]}px, 1fr))`,
              }}
            >
              {showOfficialCard && officialUrl ? (
                <Focusable
                  key="official-steam"
                  data-artwork-initial-focus=""
                  className={`${artworkBrowserClass}__card`}
                  noFocusRing
                  onActivate={() => void applyOfficial(activeSlot)}
                  onClick={() => void applyOfficial(activeSlot)}
                  onGamepadFocus={maybeFetchNextPage}
                  onOKActionDescription={t("editor.artwork.applyAction")}
                  onMenuButton={(evt) => openCardMenu(activeSlot, null, evt.currentTarget)}
                  onMenuActionDescription={t("editor.artwork.optionsActionHint")}
                >
                  <div
                    className={`${artworkBrowserClass}__card-media${
                      activeSlot === "logo" || activeSlot === "icon" ? " is-transparent-bg" : ""
                    }${officialApplied ? " is-applied" : ""}`}
                    style={{ aspectRatio: SLOT_ASPECT_RATIO[activeSlot] }}
                  >
                    <img
                      className={`${artworkBrowserClass}__card-img`}
                      src={officialUrl}
                      alt=""
                      onLoad={(event) =>
                        setOfficialImageSize({
                          url: officialUrl,
                          width: event.currentTarget.naturalWidth,
                          height: event.currentTarget.naturalHeight,
                        })
                      }
                      style={{
                        objectFit:
                          activeSlot === "logo" || activeSlot === "icon" ? "contain" : "cover",
                      }}
                    />
                    <div className={`${artworkBrowserClass}__badges`}>
                      {officialApplied ? (
                        <span className={`${artworkBrowserClass}__badge ${artworkBrowserClass}__badge--applied`}>
                          {badgeAppliedLabel}
                        </span>
                      ) : null}
                      <span
                        className={`${artworkBrowserClass}__badge ${artworkBrowserClass}__badge--official`}
                      >
                        {t("editor.artwork.badgeOfficial")}
                      </span>
                    </div>
                    {snapshot.settings.showAssetAuthor ||
                    (snapshot.settings.showAssetSize && officialSizeLabel) ? (
                      <div className={`${artworkBrowserClass}__overlay`} aria-hidden="true">
                        {snapshot.settings.showAssetAuthor ? (
                          <span className={`${artworkBrowserClass}__overlay-author`}>
                            {t("editor.artwork.officialSourceLabel")}
                          </span>
                        ) : null}
                        {snapshot.settings.showAssetSize && officialSizeLabel ? (
                          <span className={`${artworkBrowserClass}__overlay-size`}>
                            {officialSizeLabel}
                          </span>
                        ) : null}
                      </div>
                    ) : null}
                  </div>
                </Focusable>
              ) : null}

              {!officialOnly && !missingKey
                ? assets.map((asset, idx) => {
                    const author = asset.author.name || t("editor.artwork.unknownAuthor");
                    const sizeLabel =
                      asset.width > 0 && asset.height > 0
                        ? `${asset.width}x${asset.height}`
                        : null;
                    const showOverlay =
                      snapshot.settings.showAssetAuthor ||
                      (snapshot.settings.showAssetSize && sizeLabel !== null);
                    return (
                      <Focusable
                        key={asset.id}
                        data-artwork-initial-focus={idx === 0 && !showOfficialCard ? "" : undefined}
                        className={`${artworkBrowserClass}__card`}
                        noFocusRing
                        onActivate={() => void applySgdb(activeSlot, asset)}
                        onClick={() => void applySgdb(activeSlot, asset)}
                        onGamepadFocus={maybeFetchNextPage}
                        onOKActionDescription={t("editor.artwork.applyAction")}
                        onMenuButton={(evt) => openCardMenu(activeSlot, asset, evt.currentTarget)}
                        onMenuActionDescription={t("editor.artwork.optionsActionHint")}
                      >
                        <div
                          className={`${artworkBrowserClass}__card-media${
                            activeSlot === "logo" || activeSlot === "icon" ? " is-transparent-bg" : ""
                          }${asset.id === appliedAssetId ? " is-applied" : ""}`}
                          style={{ aspectRatio: SLOT_ASPECT_RATIO[activeSlot] }}
                        >
                          <img
                            className={`${artworkBrowserClass}__card-img`}
                            src={asset.thumb}
                            alt=""
                            loading="lazy"
                            style={{
                              objectFit:
                                activeSlot === "logo" || activeSlot === "icon" ? "contain" : "cover",
                            }}
                          />
                          <div className={`${artworkBrowserClass}__badges${asset.notes?.trim() ? ` ${artworkBrowserClass}__badges--has-notes` : ""}`}>
                            {asset.id === appliedAssetId ? (
                              <span className={`${artworkBrowserClass}__badge ${artworkBrowserClass}__badge--applied`}>
                                {badgeAppliedLabel}
                              </span>
                            ) : null}
                            {asset.animated ? (
                              <span
                                className={`${artworkBrowserClass}__badge ${artworkBrowserClass}__badge--animated`}
                              >
                                {t("editor.artwork.badgeAnimated")}
                              </span>
                            ) : null}
                          </div>
                          {asset.notes?.trim() ? (
                            <span
                              className={`${artworkBrowserClass}__notes`}
                              title={hasNotesLabel}
                              aria-label={hasNotesLabel}
                              role="img"
                            >
                              {notesIcon}
                            </span>
                          ) : null}
                          {showOverlay ? (
                            <div className={`${artworkBrowserClass}__overlay`} aria-hidden="true">
                              {snapshot.settings.showAssetAuthor ? (
                                <span className={`${artworkBrowserClass}__overlay-author`}>
                                  {author}
                                </span>
                              ) : null}
                              {snapshot.settings.showAssetSize && sizeLabel ? (
                                <span className={`${artworkBrowserClass}__overlay-size`}>
                                  {sizeLabel}
                                </span>
                              ) : null}
                            </div>
                          ) : null}
                        </div>
                      </Focusable>
                    );
                  })
                : null}
            </Focusable>
          ) : null}

          {showEmptyNotice ? (
            <div className={`${artworkBrowserClass}__notice`}>
              <div style={{ fontSize: 13, color: colors.textSecondary }}>
                {!sgdbGame
                  ? t("editor.artwork.noGameMatched")
                  : t("editor.artwork.noAssetsForFilter")}
              </div>
              <Focusable flow-children="horizontal" style={{ display: "flex", gap: 8 }}>
                <DialogButton
                  className={`${artworkBrowserClass}__action-btn`}
                  data-artwork-initial-focus={noticeFocusTarget === (sgdbGame ? "filter" : "game") ? "" : undefined}
                  onClick={sgdbGame ? openFilterModal : openGameModal}
                >
                  {t(
                    sgdbGame
                      ? "editor.artwork.filterButton"
                      : "editor.artwork.changeGameButton",
                  )}
                </DialogButton>
              </Focusable>
            </div>
          ) : null}

          {loadingAssets ? (
            appendingAssets ? (
              <div className={`${artworkBrowserClass}__loading-more`}>
                {t("editor.artwork.loadingMore")}
              </div>
            ) : (
              <Field
                focusable={false}
                description={t("editor.artwork.loading")}
                bottomSeparator="none"
              />
            )
          ) : null}
        </>
      ) : (
        // A container target, so entry and tab switches can land focus inside the Manage panel.
        <Focusable data-artwork-initial-focus="">
          <ArtworkManageTab
            appId={appId}
            gameName={gameName}
            isSteamGame={isSteamGame}
            savedSteamAppId={savedSteamAppId}
            unsavedSteamAppId={unsavedSteamAppId}
            state={artworkState}
            busy={busy}
            onBusyChange={setActionBusy}
            onRefreshState={loadArtworkState}
            onSelectSlotTab={selectTab}
            onGoToSteamMatch={onGoToSteamMatch}
            onSaveMatch={onSaveMatch}
          />
        </Focusable>
      )}
    </Focusable>
  );
}
