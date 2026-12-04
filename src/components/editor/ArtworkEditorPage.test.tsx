import { describe, expect, it, vi } from "vitest";
import type { ReactElement } from "react";

const ui = vi.hoisted(() => ({ showModal: vi.fn(), showContextMenu: vi.fn() }));
const defaultSettings = vi.hoisted(() => ({
  autoApply: false,
  preserveExisting: true,
  slots: { cover: true, wide: true, hero: true, logo: true, icon: true },
  sgdbApiKey: "",
  showAssetAuthor: false,
  showAssetSize: false,
  translucentHeader: false,
  matchRecentsCapsule: false,
  defaultTab: "cover" as const,
  tabOrder: ["cover", "wide", "hero", "logo", "icon", "manage"] as const,
  hiddenTabs: [] as ("cover" | "wide" | "hero" | "logo" | "icon")[],
  filters: {
    cover: { dimensions: ["600x900", "342x482", "660x930"], styles: [], mimes: [], types: ["static"], nsfw: false, humor: true, epilepsy: false },
    wide: { dimensions: ["460x215", "920x430"], styles: [], mimes: [], types: ["static"], nsfw: false, humor: true, epilepsy: false },
    hero: { dimensions: ["1920x620", "3840x1240", "1600x650"], styles: [], mimes: [], types: ["static"], nsfw: false, humor: true, epilepsy: false },
    logo: { dimensions: [], styles: [], mimes: [], types: ["static"], nsfw: false, humor: true, epilepsy: false },
    icon: { dimensions: [], styles: [], mimes: [], types: ["static"], nsfw: false, humor: true, epilepsy: false },
  },
}));
const ctrl = vi.hoisted(() => ({
  getSnapshot: vi.fn(() => ({
    settings: structuredClone(defaultSettings),
    settingsLoaded: true,
    settingsError: "",
    sgdbKeyStatus: { hasUserKey: true, hasBuiltInKey: false, configured: true },
    summary: {
      matched: 0,
      complete: 0,
      missing_games: 0,
      missing_slots: 0,
      existing_enabled_slots: 0,
      locked_games: 0,
    },
    summaryLoaded: true,
    busy: false,
    progress: null,
    sgdbInstalled: false,
    revision: 0,
  })),
  subscribe: vi.fn(() => () => undefined),
  ensureSettingsLoaded: vi.fn(() => Promise.resolve(structuredClone(defaultSettings))),
  setGameLocked: vi.fn(),
  applySingleSlot: vi.fn(),
  applySgdbAsset: vi.fn(),
  applyLocalFile: vi.fn(),
  applyTransparentSlot: vi.fn(),
  clearSingleSlot: vi.fn(),
  applyForGame: vi.fn(),
  updateSlotFilter: vi.fn(),
}));
const hookState = vi.hoisted(() => ({
  cursor: 0,
  effectCursor: 0,
  effectDeps: [] as (readonly unknown[] | undefined)[],
  slots: [] as unknown[],
  memoCursor: 0,
  memos: [] as { deps: unknown[]; value: unknown }[],
  refs: [] as { current: unknown }[],
  effects: [] as (() => void)[],
}));
const nav = vi.hoisted(() => ({ nativeFocusedElement: vi.fn(), takeNativeFocus: vi.fn() }));

vi.mock("react", () => ({
  useState: (initial: unknown) => {
    const idx = hookState.cursor++;
    if (idx >= hookState.slots.length) {
      hookState.slots.push(typeof initial === "function" ? (initial as () => unknown)() : initial);
    }
    return [hookState.slots[idx], (val: unknown) => {
      hookState.slots[idx] = typeof val === "function" ? (val as (p: unknown) => unknown)(hookState.slots[idx]) : val;
    }];
  },
  useCallback: <T,>(fn: T) => fn,
  useMemo: <T,>(fn: () => T, deps: unknown[]) => {
    const idx = hookState.memoCursor++;
    const prev = hookState.memos[idx];
    if (prev && prev.deps.length === deps.length && prev.deps.every((dep, i) => Object.is(dep, deps[i]))) {
      return prev.value as T;
    }
    const value = fn();
    hookState.memos[idx] = { deps, value };
    return value;
  },
  useRef: <T,>(initial: T) => {
    const ref = { current: initial };
    hookState.refs.push(ref);
    return ref;
  },
  // Recorded so tests can explicitly run effects and control their async work.
  useEffect: (effect: () => void, deps?: readonly unknown[]) => {
    const idx = hookState.effectCursor++;
    const previous = hookState.effectDeps[idx];
    const changed = deps === undefined || !previous || deps.length !== previous.length ||
      deps.some((dep, i) => !Object.is(dep, previous[i]));
    hookState.effectDeps[idx] = deps;
    hookState.effects.push(changed ? effect : () => undefined);
  },
}));
vi.mock("@decky/api", () => ({ callable: () => vi.fn(), openFilePicker: vi.fn() }));
vi.mock("@decky/ui", () => ({
  ButtonItem: "ButtonItem",
  ConfirmModal: "ConfirmModal",
  DialogControlsSection: "DialogControlsSection",
  DialogControlsSectionHeader: "DialogControlsSectionHeader",
  DialogButton: "DialogButton",
  Field: "Field",
  Focusable: "Focusable",
  GamepadButton: { BUMPER_LEFT: 5, BUMPER_RIGHT: 6 },
  Menu: "Menu",
  MenuItem: "MenuItem",
  ModalRoot: "ModalRoot",
  NavEntryPositionPreferences: { PREFERRED_CHILD: "preferred-child" },
  SliderField: "SliderField",
  TextField: "TextField",
  ToggleField: "ToggleField",
  showContextMenu: ui.showContextMenu,
  showModal: ui.showModal,
}));
vi.mock("../../artwork/controller", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  artworkController: ctrl,
}));
vi.mock("../../backend", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getGameArtworkState: vi.fn(),
  sgdbListAssets: vi.fn(),
  sgdbResolveGame: vi.fn(),
  sgdbSearchGames: vi.fn(),
  setSgdbGameOverride: vi.fn(),
  clearSgdbGameOverride: vi.fn(),
}));
vi.mock("../../i18n", () => ({
  useT: () => (key: string) => key,
  translateBackendError: (e: unknown) => String(e),
}));
vi.mock("../../toast", () => ({ toastSuccess: vi.fn(), toastError: vi.fn() }));
vi.mock("../../steam/nativeFocus", () => nav);
vi.mock("../../steam/steamGlyph", () => ({
  SteamActionButton: { LeftBumper: 12, RightBumper: 13 },
  SteamActionGlyph: "SteamActionGlyph",
}));

import { DEFAULT_ARTWORK_SETTINGS, defaultSlotFilter } from "../../artwork/controller";
import { getGameArtworkState, sgdbListAssets, sgdbResolveGame } from "../../backend";
import { toastError, toastSuccess } from "../../toast";

import {
  ArtworkEditorPage,
  computeVisibleArtworkTabs,
  countActiveSlotFilters,
  pinArtworkHeader,
  resolveInitialArtworkTab,
} from "./ArtworkEditorPage";
import { logoPreviewBoxStyle } from "./artwork/LogoPositionerModal";

type Node = { type?: unknown; props?: Record<string, any> };
const nodes = (node: unknown): Node[] => {
  if (node == null || typeof node !== "object") return [];
  if (Array.isArray(node)) return node.flatMap(nodes);
  const el = node as Node;
  return [el, ...nodes(el.props?.children)];
};

const rerenderPage = (props: Parameters<typeof ArtworkEditorPage>[0]) => {
  hookState.cursor = 0;
  hookState.effectCursor = 0;
  hookState.memoCursor = 0;
  hookState.refs = [];
  hookState.effects = [];
  return ArtworkEditorPage(props) as ReactElement;
};

const renderPage = (props: Parameters<typeof ArtworkEditorPage>[0]) => {
  hookState.slots = [];
  hookState.memos = [];
  hookState.effectDeps = [];
  return rerenderPage(props);
};
const hasRenderedAssetError = (root: unknown, message: string) =>
  nodes(root).some((node) =>
    node.type === "Field" &&
    nodes(node.props?.description).some((description) =>
      description.type === "span" && description.props?.children === message,
    ),
  );

const flushEffects = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
const setArtworkOverlaySettings = (showAuthor: boolean, showSize: boolean) => {
  const snapshot = hookState.slots[0];
  if (!snapshot || typeof snapshot !== "object" || !("settings" in snapshot)) {
    throw new Error("Artwork settings state is unavailable");
  }
  const settings = snapshot.settings;
  if (
    !settings ||
    typeof settings !== "object" ||
    !("showAssetAuthor" in settings) ||
    !("showAssetSize" in settings)
  ) {
    throw new Error("Artwork overlay settings are unavailable");
  }
  settings.showAssetAuthor = showAuthor;
  settings.showAssetSize = showSize;
};
const artworkPageProps = {
  appId: 1091500,
  gameName: "Cyberpunk 2077",
  isSteamGame: true,
  savedSteamAppId: 1091500,
  unsavedSteamAppId: 1091500,
  entryBusy: false,
  onGoToSteamMatch: vi.fn(),
  onSaveMatch: vi.fn(),
};
const coverArtworkState = (present: boolean, applied: unknown = null) => ({
  slots: {
    cover: {
      present,
      preview_data_url: null,
      steam_url: "official-artwork",
      available: true,
      applied,
    },
  },
});
const sgdbAsset = (id: number, notes: string | null = null) => ({
  id,
  url: "asset",
  thumb: "thumbnail",
  width: 600,
  height: 900,
  mime: "image/png",
  style: "alternate",
  animated: false,
  nsfw: false,
  humor: false,
  epilepsy: false,
  notes,
  author: { name: "Artist", steam64: "", avatar: "" },
});
describe("ArtworkEditorPage", () => {
  it("computes visible tabs respecting tabOrder, hiddenTabs, and keeping manage visible", () => {
    const custom = {
      ...DEFAULT_ARTWORK_SETTINGS,
      tabOrder: ["hero", "cover", "wide", "logo", "icon", "manage"] as const,
      hiddenTabs: ["wide", "icon"] as ("wide" | "icon")[],
      defaultTab: "wide" as const,
    };
    expect(computeVisibleArtworkTabs({ ...custom, tabOrder: [...custom.tabOrder] })).toEqual([
      "hero",
      "cover",
      "logo",
      "manage",
    ]);
    // Hidden defaultTab falls back to first visible tab.
    expect(resolveInitialArtworkTab({ ...custom, tabOrder: [...custom.tabOrder] })).toBe("hero");
  });

  it("counts non-default slot filter selections", () => {
    const base = defaultSlotFilter("cover");
    expect(countActiveSlotFilters("cover", base)).toBe(0);
    expect(
      countActiveSlotFilters("cover", {
        ...base,
        nsfw: true,
        styles: ["alternate"],
      }),
    ).toBe(2);
  });

  it("does not show the empty notice before the game resolves", () => {
    const root = renderPage({
      appId: 1091500,
      gameName: "Cyberpunk 2077",
      isSteamGame: true,
      savedSteamAppId: null,
      unsavedSteamAppId: null,
      entryBusy: false,
      onGoToSteamMatch: vi.fn(),
      onSaveMatch: vi.fn(),
    });
    expect(nodes(root).some((n) => n.props?.className?.endsWith("__notice"))).toBe(false);
  });

  it("shows non-blocking Save Steam Match banner when unsaved preview exists while keeping artwork tabs interactive", () => {
    const onSaveMatch = vi.fn();
    const root = renderPage({
      appId: 1001,
      gameName: "Hades II",
      isSteamGame: false,
      savedSteamAppId: null,
      unsavedSteamAppId: 1145350,
      entryBusy: false,
      onGoToSteamMatch: vi.fn(),
      onSaveMatch,
    });
    const tree = nodes(root);
    const saveBtn = tree.find(
      (n) => n.type === "DialogButton" && n.props?.children === "editor.artwork.saveMatchAction",
    )!;
    expect(saveBtn).toBeDefined();
    saveBtn.props!.onClick();
    expect(onSaveMatch).toHaveBeenCalledTimes(1);
    // All 6 slot tabs render immediately.
    const tabLabels = tree
      .filter((n) => typeof n.props?.className === "string" && n.props.className.includes("__tab"))
      .filter((n) => !n.props.className.includes("__tabs") && !n.props.className.includes("__tab-list"))
      .map((n) => n.props?.children);
    expect(tabLabels).toHaveLength(6);
  });

  it("switches focusable slot tabs with L1/R1, D-pad focus, or touch", () => {
    const root = renderPage({
      appId: 1091500,
      gameName: "Cyberpunk 2077",
      isSteamGame: true,
      savedSteamAppId: 1091500,
      unsavedSteamAppId: 1091500,
      entryBusy: false,
      onGoToSteamMatch: vi.fn(),
      onSaveMatch: vi.fn(),
    });
    const tab = (id: string) => nodes(root).find((n) => n.props?.["data-artwork-tab"] === id)!;
    expect(hookState.slots[1]).toBe("cover");
    expect(tab("cover").type).toBe("Focusable");
    expect(tab("cover").props?.preferredFocus).toBe(true);
    expect(
      nodes(root).find(
        (n) => n.type === "Focusable" && n.props?.className?.endsWith("__tab-list"),
      )?.props?.navEntryPreferPosition,
    ).toBe("preferred-child");

    root.props.onButtonDown({ detail: { button: 6 } }); // R1 -> wide
    expect(hookState.slots[1]).toBe("wide");
    root.props.onButtonDown({ detail: { button: 5 } }); // L1 -> back to cover
    expect(hookState.slots[1]).toBe("cover");
    tab("hero").props!.onClick(); // touch
    expect(hookState.slots[1]).toBe("hero");
    tab("wide").props!.onGamepadFocus({});
    expect(hookState.slots[1]).toBe("wide");
    expect(hookState.refs[2].current).toBe(false);
  });

  it("cancels the entry card jump when L1/R1 changes the tab", () => {
    const root = renderPage({
      appId: 1091500,
      gameName: "Cyberpunk 2077",
      isSteamGame: true,
      savedSteamAppId: 1091500,
      unsavedSteamAppId: 1091500,
      entryBusy: false,
      onGoToSteamMatch: vi.fn(),
      onSaveMatch: vi.fn(),
    });
    root.props.onButtonDown({ detail: { button: 6 } });
    expect(hookState.slots[1]).toBe("wide");
    expect(hookState.refs[2].current).toBe(false);
  });

  it("hides artwork overlays by default and shows configured author and size", () => {
    const props = {
      appId: 1091500,
      gameName: "Cyberpunk 2077",
      isSteamGame: true,
      savedSteamAppId: null,
      unsavedSteamAppId: null,
      entryBusy: false,
      onGoToSteamMatch: vi.fn(),
      onSaveMatch: vi.fn(),
    };
    const asset = {
      id: 1,
      url: "asset",
      thumb: "thumbnail",
      animated: false,
      author: { name: "Artist" },
      width: 600,
      height: 900,
    };
    renderPage(props);
    hookState.slots[3] = { id: 42, name: "Cyberpunk 2077" };
    hookState.slots[7] = [asset];
    let root = rerenderPage(props);
    expect(nodes(root).some((n) => n.props?.className?.includes("__overlay"))).toBe(false);

    setArtworkOverlaySettings(true, true);
    root = rerenderPage(props);
    const overlay = nodes(root).find((n) => n.props?.className?.endsWith("__overlay"))!;
    const overlayNodes = nodes(overlay);
    expect(
      overlayNodes.find((n) => n.props?.className?.endsWith("__overlay-author"))?.props?.children,
    ).toBe("Artist");
    expect(
      overlayNodes.find((n) => n.props?.className?.endsWith("__overlay-size"))?.props?.children,
    ).toBe("600x900");
  });
  it("marks the matching SteamGridDB card as applied", () => {
    renderPage(artworkPageProps);
    hookState.slots[2] = coverArtworkState(true, { source: "sgdb", sgdb_id: 42, steam_appid: null });
    hookState.slots[3] = { id: 42, name: "Cyberpunk 2077" };
    hookState.slots[5] = false;
    hookState.slots[7] = [sgdbAsset(42)];
    const root = rerenderPage(artworkPageProps);

    const card = nodes(root).find(
      (n) =>
        n.props?.className?.endsWith("__card") &&
        nodes(n).some((child) => child.props?.className?.includes("__card-media is-applied")),
    )!;
    const tree = nodes(card);
    expect(tree.some((n) => n.props?.children === "editor.artwork.badgeApplied")).toBe(true);
  });

  it("marks Official artwork when Steam has no custom image", () => {
    renderPage(artworkPageProps);
    hookState.slots[2] = coverArtworkState(false);
    const root = rerenderPage(artworkPageProps);

    const card = nodes(root).find((n) => n.props?.className?.endsWith("__card"))!;
    expect(nodes(card).some((n) => n.props?.children === "editor.artwork.badgeApplied")).toBe(true);
  });

  it("does not mark Official artwork on a shortcut without a custom image", () => {
    const shortcutProps = { ...artworkPageProps, appId: 2292724879 };
    renderPage(shortcutProps);
    hookState.slots[2] = coverArtworkState(false);
    const root = rerenderPage(shortcutProps);

    const card = nodes(root).find((n) => n.props?.className?.endsWith("__card"))!;
    expect(nodes(card).some((n) => n.props?.children === "editor.artwork.badgeApplied")).toBe(false);
  });

  it("marks Official artwork from an applied record", () => {
    renderPage(artworkPageProps);
    hookState.slots[2] = coverArtworkState(true, { source: "official", sgdb_id: null, steam_appid: artworkPageProps.savedSteamAppId });
    const root = rerenderPage(artworkPageProps);

    const card = nodes(root).find((n) => n.props?.className?.endsWith("__card"))!;
    expect(nodes(card).some((n) => n.props?.children === "editor.artwork.badgeApplied")).toBe(true);
  });
  it("does not mark Official after the shortcut is rematched", () => {
    renderPage(artworkPageProps);
    hookState.slots[2] = coverArtworkState(true, {
      source: "official",
      sgdb_id: null,
      steam_appid: artworkPageProps.savedSteamAppId + 1,
    });
    hookState.slots[3] = { id: 42, name: "Cyberpunk 2077" };
    hookState.slots[5] = false;
    const root = rerenderPage(artworkPageProps);

    const card = nodes(root).find((n) => n.props?.className?.endsWith("__card"))!;
    expect(nodes(card).some((n) => n.props?.children === "editor.artwork.badgeApplied")).toBe(false);
    expect(nodes(root).some((n) => n.props?.children === "editor.artwork.currentNotInList")).toBe(true);
  });

  it("shows a notes chip only for SGDB assets with notes", () => {
    renderPage(artworkPageProps);
    hookState.slots[2] = coverArtworkState(false);
    hookState.slots[3] = { id: 42, name: "Cyberpunk 2077" };
    hookState.slots[5] = false;
    hookState.slots[7] = [sgdbAsset(42, "Has notes"), sgdbAsset(43, "  ")];
    const root = rerenderPage(artworkPageProps);

    const chips = nodes(root).filter((n) => n.props?.className?.endsWith("__notes"));
    expect(chips).toHaveLength(1);
    expect(chips[0].props).toMatchObject({
      title: "editor.artwork.hasNotes",
      "aria-label": "editor.artwork.hasNotes",
    });
    expect(
      nodes(root).some((n) => n.props?.className?.includes("__badges--has-notes")),
    ).toBe(true);
  });

  it("shows the current-image pill with more pages when there is no applied record", () => {
    renderPage(artworkPageProps);
    hookState.slots[2] = coverArtworkState(true);
    hookState.slots[3] = { id: 42, name: "Cyberpunk 2077" };
    hookState.slots[5] = false;
    hookState.slots[9] = true;
    const root = rerenderPage(artworkPageProps);

    expect(nodes(root).some((n) => n.props?.children === "editor.artwork.currentNotInList")).toBe(true);
  });

  it("waits for later pages before showing the current-image pill for an applied SGDB asset", () => {
    renderPage(artworkPageProps);
    hookState.slots[2] = coverArtworkState(true, { source: "sgdb", sgdb_id: 99, steam_appid: null });
    hookState.slots[3] = { id: 42, name: "Cyberpunk 2077" };
    hookState.slots[5] = false;
    hookState.slots[9] = true;
    const root = rerenderPage(artworkPageProps);

    expect(nodes(root).some((n) => n.props?.children === "editor.artwork.currentNotInList")).toBe(false);
  });

  it("shows the current-image pill in Official-only mode for a custom image", () => {
    renderPage(artworkPageProps);
    hookState.slots[2] = coverArtworkState(true);
    hookState.slots[3] = { id: 42, name: "Cyberpunk 2077" };
    hookState.slots[5] = false;
    hookState.slots[12] = true;
    const root = rerenderPage(artworkPageProps);

    expect(nodes(root).some((n) => n.props?.children === "editor.artwork.currentNotInList")).toBe(true);
  });


  it("shows official artwork size from the loaded image dimensions", () => {
    const props = {
      appId: 1091500,
      gameName: "Cyberpunk 2077",
      isSteamGame: true,
      savedSteamAppId: 1091500,
      unsavedSteamAppId: 1091500,
      entryBusy: false,
      onGoToSteamMatch: vi.fn(),
      onSaveMatch: vi.fn(),
    };
    renderPage(props);
    setArtworkOverlaySettings(false, true);
    hookState.slots[2] = {
      slots: {
        cover: {
          present: false,
          available: true,
          steam_url: "official-artwork",
          preview_data_url: null,
          applied: null,
        },
      },
    };
    let root = rerenderPage(props);
    const image = nodes(root).find((n) => n.props?.className?.endsWith("__card-img"))!;
    image.props!.onLoad({ currentTarget: { naturalWidth: 1920, naturalHeight: 1080 } });
    root = rerenderPage(props);
    const overlay = nodes(root).find((n) => n.props?.className?.endsWith("__overlay"))!;
    expect(
      nodes(overlay).find((n) => n.props?.className?.endsWith("__overlay-size"))?.props?.children,
    ).toBe("1920x1080");
  });

  it("opens a tile context menu from the menu-button handler", () => {
    ui.showContextMenu.mockClear();
    const props = {
      appId: 1091500,
      gameName: "Cyberpunk 2077",
      isSteamGame: true,
      savedSteamAppId: null,
      unsavedSteamAppId: null,
      entryBusy: false,
      onGoToSteamMatch: vi.fn(),
      onSaveMatch: vi.fn(),
    };
    renderPage(props);
    hookState.slots[3] = { id: 42, name: "Cyberpunk 2077" };
    hookState.slots[7] = [{
      id: 1,
      url: "asset",
      thumb: "thumbnail",
      animated: false,
      author: { name: "Artist" },
      width: 600,
      height: 900,
    }];
    const root = rerenderPage(props);
    const card = nodes(root).find((n) => n.props?.className?.endsWith("__card"))!;
    const target = {};
    card.props!.onMenuButton({ currentTarget: target });
    const [menu, menuTarget] = ui.showContextMenu.mock.calls[0];
    expect(menuTarget).toBe(target);
    expect((menu as ReactElement<{ label: string }>).props.label).toBe(
      "editor.artwork.menuTitleCommunity",
    );
    const menuItems = nodes(menu).filter((n) => n.type === "MenuItem");
    expect(menuItems.map((item) => item.props?.children)).toEqual([
      "editor.artwork.menuApply",
      "editor.artwork.menuCropAndFit",
      "editor.artwork.menuViewDetails",
      "editor.artwork.menuFilter",
      "editor.artwork.menuChangeGame",
    ]);
    expect(menuItems[0].props?.tone).toBe("emphasis");
  });

  it("shows Crop & fit in the card Options menu for static cover/wide/hero cards and hides it on animated assets, logo, and icon", () => {
    ui.showContextMenu.mockClear();
    ui.showModal.mockClear();

    renderPage(artworkPageProps);
    // State slots: 1 = activeTab, 2 = artworkState, 3 = sgdbGame, 5 = resolvingGame, 6 = missingKey, 7 = assets
    hookState.slots[1] = "hero";
    hookState.slots[2] = {
      slots: {
        hero: { present: false, preview_data_url: null, steam_url: "official-hero", available: true, applied: null },
        logo: { present: true, preview_data_url: "data:image/png;base64,LOGO", steam_url: null, available: false, applied: null },
      },
    };
    hookState.slots[3] = { id: 42, name: "Cyberpunk 2077" };
    hookState.slots[5] = false;
    hookState.slots[6] = false;
    hookState.slots[7] = [
      sgdbAsset(10),
      { ...sgdbAsset(11), animated: true },
    ];

    const root = rerenderPage(artworkPageProps);
    const cards = nodes(root).filter(
      (node) => typeof node.props?.className === "string" && node.props.className.endsWith("__card"),
    );
    expect(cards).toHaveLength(3); // Official + static SGDB + animated SGDB

    const lastCallArg = (calls: unknown[][]) => calls[calls.length - 1]?.[0];

    // Official hero card -> includes Crop & fit with official source
    cards[0].props!.onMenuButton({ currentTarget: {} });
    const officialMenu = lastCallArg(ui.showContextMenu.mock.calls);
    expect(
      nodes(officialMenu).some(
        (node) => node.type === "MenuItem" && node.props?.children === "editor.artwork.menuCropAndFit",
      ),
    ).toBe(true);

    // Static SGDB hero card -> includes Crop & fit and opens ArtworkCropModal with logoPreviewUrl
    cards[1].props!.onMenuButton({ currentTarget: {} });
    const staticMenu = lastCallArg(ui.showContextMenu.mock.calls);
    const cropItem = nodes(staticMenu).find(
      (node) => node.type === "MenuItem" && node.props?.children === "editor.artwork.menuCropAndFit",
    );
    expect(cropItem).toBeDefined();
    cropItem!.props!.onSelected();
    const openedModal = lastCallArg(ui.showModal.mock.calls) as ReactElement<{
      slot: string;
      logoPreviewUrl: string | null;
      source: { kind: string };
      onApplied?: () => void;
    }>;
    expect(openedModal.props.slot).toBe("hero");
    expect(openedModal.props.logoPreviewUrl).toBe("data:image/png;base64,LOGO");
    expect(openedModal.props.source.kind).toBe("sgdb");
    // Applying shows the applied toast without redundantly reloading artwork state (revision effect handles reload).
    vi.mocked(toastSuccess).mockClear();
    vi.mocked(getGameArtworkState).mockClear();
    openedModal.props.onApplied?.();
    expect(toastSuccess).toHaveBeenCalledWith(
      "artwork.toast.appliedTitle",
      "editor.artwork.appliedSlotBody",
    );
    expect(getGameArtworkState).not.toHaveBeenCalled();

    // Animated SGDB hero card -> hides Crop & fit
    cards[2].props!.onMenuButton({ currentTarget: {} });
    const animatedMenu = lastCallArg(ui.showContextMenu.mock.calls);
    expect(
      nodes(animatedMenu).some(
        (node) => node.type === "MenuItem" && node.props?.children === "editor.artwork.menuCropAndFit",
      ),
    ).toBe(false);

    // Logo and Icon tabs -> hide Crop & fit
    for (const slot of ["logo", "icon"] as const) {
      hookState.slots[1] = slot;
      const slotRoot = rerenderPage(artworkPageProps);
      const slotCards = nodes(slotRoot).filter(
        (node) => typeof node.props?.className === "string" && node.props.className.endsWith("__card"),
      );
      slotCards[0].props!.onMenuButton({ currentTarget: {} });
      const slotMenu = lastCallArg(ui.showContextMenu.mock.calls);
      expect(
        nodes(slotMenu).some(
          (node) => node.type === "MenuItem" && node.props?.children === "editor.artwork.menuCropAndFit",
        ),
      ).toBe(false);
    }
  });

  it("blocks opening Crop & fit while busy and matches Manage tab logo preview fallback rules", () => {
    const openHeroCrop = (
      pageProps: typeof artworkPageProps,
      logoSlot: { present: boolean; preview_data_url: string | null; steam_url: string | null },
    ) => {
      ui.showContextMenu.mockClear();
      ui.showModal.mockClear();
      renderPage(pageProps);
      hookState.slots[1] = "hero";
      hookState.slots[2] = {
        slots: {
          hero: { present: false, preview_data_url: null, steam_url: "official-hero", available: true, applied: null },
          logo: { ...logoSlot, available: Boolean(logoSlot.steam_url), applied: null },
        },
      };
      hookState.slots[3] = { id: 42, name: "Cyberpunk 2077" };
      hookState.slots[5] = false;
      hookState.slots[6] = false;
      hookState.slots[7] = [sgdbAsset(10)];
      const root = rerenderPage(pageProps);
      const cards = nodes(root).filter(
        (node) => typeof node.props?.className === "string" && node.props.className.endsWith("__card"),
      );
      cards[1].props!.onMenuButton({ currentTarget: {} });
      const menu = ui.showContextMenu.mock.calls[ui.showContextMenu.mock.calls.length - 1]?.[0];
      const cropItem = nodes(menu).find(
        (node) => node.type === "MenuItem" && node.props?.children === "editor.artwork.menuCropAndFit",
      );
      cropItem!.props!.onSelected();
      return ui.showModal.mock.calls[0]?.[0] as ReactElement<{ logoPreviewUrl: string | null }> | undefined;
    };

    // Busy editor must block Crop & fit so it cannot race an active bulk run.
    expect(
      openHeroCrop(
        { ...artworkPageProps, entryBusy: true },
        { present: false, preview_data_url: null, steam_url: "https://steam/logo.png" },
      ),
    ).toBeUndefined();

    // Steam game with no custom logo falls back to official Steam logo URL.
    expect(
      openHeroCrop(
        { ...artworkPageProps, isSteamGame: true },
        { present: false, preview_data_url: null, steam_url: "https://steam/logo.png" },
      )?.props.logoPreviewUrl,
    ).toBe("https://steam/logo.png");

    // Present custom logo without preview (>4 MiB / unreadable) must NOT substitute official logo.
    expect(
      openHeroCrop(
        { ...artworkPageProps, isSteamGame: true },
        { present: true, preview_data_url: null, steam_url: "https://steam/logo.png" },
      )?.props.logoPreviewUrl,
    ).toBeNull();

    // Non-Steam shortcut without custom logo must NOT show matched Steam game's official logo.
    expect(
      openHeroCrop(
        { ...artworkPageProps, isSteamGame: false },
        { present: false, preview_data_url: null, steam_url: "https://steam/logo.png" },
      )?.props.logoPreviewUrl,
    ).toBeNull();
  });

  it("fetches the next artwork page when a tile in the last grid row receives focus", () => {
    vi.mocked(sgdbListAssets).mockResolvedValueOnce({
      items: [],
      page: 2,
      total: 3,
      has_more: false,
    });
    const props = {
      appId: 1091500,
      gameName: "Cyberpunk 2077",
      isSteamGame: true,
      savedSteamAppId: null,
      unsavedSteamAppId: null,
      entryBusy: false,
      onGoToSteamMatch: vi.fn(),
      onSaveMatch: vi.fn(),
    };
    renderPage(props);
    hookState.slots[3] = { id: 42, name: "Cyberpunk 2077" };
    hookState.slots[7] = [1, 2, 3].map((id) => ({
      id,
      url: `asset-${id}`,
      thumb: `thumbnail-${id}`,
      animated: false,
      author: { name: "Artist" },
      width: 600,
      height: 900,
    }));
    hookState.slots[8] = 1;
    hookState.slots[9] = true;
    const root = rerenderPage(props);
    const cards = nodes(root).filter((n) => n.props?.className?.endsWith("__card"));
    const tileElements: { closest: () => unknown }[] = [];
    const grid = {
      ownerDocument: {
        defaultView: {
          getComputedStyle: () => ({ gridTemplateColumns: "200px 200px" }),
        },
      },
      querySelectorAll: () => tileElements,
    };
    tileElements.push(...Array.from({ length: 3 }, () => ({ closest: () => grid })));
    cards[0].props!.onGamepadFocus({ currentTarget: tileElements[0] });
    expect(sgdbListAssets).not.toHaveBeenCalled();
    nav.takeNativeFocus.mockClear();
    cards[2].props!.onGamepadFocus({ currentTarget: tileElements[2] });
    expect(sgdbListAssets).toHaveBeenCalledWith(
      42,
      "cover",
      expect.any(Object),
      2,
    );
    expect(hookState.slots[15]).toBe(true);
    const loadingRoot = rerenderPage(props);
    expect(nodes(loadingRoot).some((n) => n.props?.className?.endsWith("__loading-more"))).toBe(true);
    expect(nav.takeNativeFocus).not.toHaveBeenCalled();
  });
  it("does not retry a failed append when a last-row tile receives focus again", async () => {
    vi.mocked(sgdbListAssets).mockClear().mockRejectedValueOnce(new Error("append failed"));
    const props = {
      appId: 1091500,
      gameName: "Cyberpunk 2077",
      isSteamGame: true,
      savedSteamAppId: null,
      unsavedSteamAppId: null,
      entryBusy: false,
      onGoToSteamMatch: vi.fn(),
      onSaveMatch: vi.fn(),
    };
    renderPage(props);
    hookState.slots[3] = { id: 42, name: "Cyberpunk 2077" };
    hookState.slots[7] = [1, 2, 3].map((id) => ({
      id,
      url: `asset-${id}`,
      thumb: `thumbnail-${id}`,
      animated: false,
      author: { name: "Artist" },
      width: 600,
      height: 900,
    }));
    hookState.slots[8] = 1;
    hookState.slots[9] = true;
    const root = rerenderPage(props);
    const cards = nodes(root).filter((n) => n.props?.className?.endsWith("__card"));
    const tileElements: { closest: () => unknown }[] = [];
    const grid = {
      ownerDocument: {
        defaultView: { getComputedStyle: () => ({ gridTemplateColumns: "200px 200px" }) },
      },
      querySelectorAll: () => tileElements,
    };
    tileElements.push(...Array.from({ length: 3 }, () => ({ closest: () => grid })));
    const focusLastCard = () => cards[2].props!.onGamepadFocus({ currentTarget: tileElements[2] });
    focusLastCard();
    expect(sgdbListAssets).toHaveBeenCalledTimes(1);
    await Promise.resolve();
    const failedRoot = rerenderPage(props);
    const failedCards = nodes(failedRoot).filter((n) => n.props?.className?.endsWith("__card"));
    failedCards[2].props!.onGamepadFocus({ currentTarget: tileElements[2] });
    expect(sgdbListAssets).toHaveBeenCalledTimes(1);
  });

  describe("focus effects", () => {
    const props = {
      appId: 1091500,
      gameName: "Cyberpunk 2077",
      isSteamGame: true,
      savedSteamAppId: 1091500,
      unsavedSteamAppId: 1091500,
      entryBusy: false,
      onGoToSteamMatch: vi.fn(),
      onSaveMatch: vi.fn(),
    };
    // Minimal stand-ins for Big Picture's DOM: the active tab, a grid card, and the sidebar.
    const makeDom = () => {
      const body = { id: "body" };
      const doc = { activeElement: body as unknown, body };
      const activeTab = { id: "active-tab" };
      const card = { id: "card", closest: () => null };
      const sidebar = { id: "sidebar", closest: () => null };
      const browser = {
        ownerDocument: doc,
        querySelector: (selector: string) =>
          selector.includes("__grid")
            ? card
            : selector.includes("data-artwork-tab")
              ? activeTab
              : null,
      };
      return { doc, activeTab, card, sidebar, browser };
    };
    // Render with artwork cards present, attach the fake DOM, and return the entry-jump effect.
    const renderWithCards = (browser: unknown) => {
      renderPage(props);
      hookState.slots[7] = [{ id: 1, url: "u", thumb: "t", animated: false, author: { name: "a" }, width: 1, height: 1 }];
      hookState.cursor = 0;
      hookState.effectCursor = 0;
      hookState.refs = [];
      hookState.effects = [];
      ArtworkEditorPage(props);
      hookState.refs[1].current = browser;
      return hookState.effects[hookState.effects.length - 1];
    };

    it("moves Steam focus from the active tab to the first card while entry focus is pending", () => {
      nav.takeNativeFocus.mockClear();
      const dom = makeDom();
      nav.nativeFocusedElement.mockReturnValue(dom.activeTab);
      renderWithCards(dom.browser)();
      expect(nav.takeNativeFocus).toHaveBeenCalledExactlyOnceWith(dom.card);
    });

    it("leaves Steam focus in the sidebar rather than stealing it for the grid", () => {
      nav.takeNativeFocus.mockClear();
      const dom = makeDom();
      dom.doc.activeElement = dom.activeTab;
      nav.nativeFocusedElement.mockReturnValue(dom.sidebar);
      renderWithCards(dom.browser)();
      expect(nav.takeNativeFocus).not.toHaveBeenCalled();
    });

    it("uses DOM focus when no Steam context is active", () => {
      nav.takeNativeFocus.mockClear();
      const dom = makeDom();
      nav.nativeFocusedElement.mockReturnValue(null);
      dom.doc.activeElement = dom.sidebar;
      renderWithCards(dom.browser)();
      expect(nav.takeNativeFocus).not.toHaveBeenCalled();
      dom.doc.activeElement = dom.doc.body;
      renderWithCards(dom.browser)();
      expect(nav.takeNativeFocus).toHaveBeenCalledExactlyOnceWith(dom.card);
    });

    it("puts Steam focus back into the new tab when L1/R1 replaces the content that held it", () => {
      vi.useFakeTimers();
      nav.takeNativeFocus.mockClear();
      const marker = { id: "new-tab-entry" };
      const newTab = { id: "wide-tab" };
      const card = { id: "old-card", isConnected: true };
      const removedCard = { id: "old-card", isConnected: false };
      const outside = { id: "sidebar" };
      const attrs: Record<string, string> = {};
      const browser = {
        ownerDocument: { activeElement: null, body: {} },
        contains: (el: unknown) => el === card,
        hasAttribute: (k: string) => k in attrs,
        setAttribute: (k: string, v: string) => { attrs[k] = v; },
        removeAttribute: (k: string) => { delete attrs[k]; },
        querySelector: (s: string) =>
          s === "[data-artwork-initial-focus]" ? marker : s === '[data-artwork-tab="wide"]' ? newTab : null,
      };
      const root = renderPage(props);
      hookState.refs[1].current = browser;
      const tabRefocus = hookState.effects[hookState.effects.length - 2];

      nav.nativeFocusedElement.mockReturnValue(card);
      root.props.onButtonDown({ detail: { button: 6 } }); // R1 while a card has focus
      // Focus leaves the card before it unmounts, with handoff suppression active so the tab does not flash white.
      expect(attrs["data-artwork-tab-handoff"]).toBe("");
      expect(nav.takeNativeFocus).toHaveBeenCalledExactlyOnceWith(newTab);
      nav.takeNativeFocus.mockClear();
      // Steam drops focus when the old card unmounts; the entry target gets focus, again if needed.
      nav.nativeFocusedElement.mockReturnValue(removedCard);
      tabRefocus();
      expect(nav.takeNativeFocus).toHaveBeenCalledExactlyOnceWith(marker);
      expect(attrs["data-artwork-tab-handoff"]).toBeUndefined();
      nav.nativeFocusedElement.mockReturnValue(null);
      vi.advanceTimersByTime(100);
      expect(nav.takeNativeFocus).toHaveBeenCalledTimes(2);
      nav.nativeFocusedElement.mockReturnValue(marker);
      vi.advanceTimersByTime(500);
      expect(nav.takeNativeFocus).toHaveBeenCalledTimes(2);

      nav.takeNativeFocus.mockClear();
      nav.nativeFocusedElement.mockReturnValue(outside);
      root.props.onButtonDown({ detail: { button: 6 } }); // focus outside the browser: leave it alone
      tabRefocus();
      vi.advanceTimersByTime(600);
      expect(nav.takeNativeFocus).not.toHaveBeenCalled();

      // Keeps handoff suppression active if Steam focus is still parked on a tab pill
      // or temporarily dropped to null during unmount before landing on a non-tab element.
      let focusedTabStillActive = true;
      let docGpFocus: unknown = newTab;
      const origQuery = browser.querySelector;
      (browser.ownerDocument as { querySelector?: (s: string) => unknown }).querySelector = (s: string) =>
        s === ".gpfocus" ? docGpFocus : null;
      browser.querySelector = (s: string) =>
        s === "[data-artwork-tab].gpfocus" ? (focusedTabStillActive ? newTab : null) : origQuery(s);
      nav.nativeFocusedElement.mockReturnValue(card);
      nav.takeNativeFocus.mockReturnValue(false);
      root.props.onButtonDown({ detail: { button: 6 } });
      expect(attrs["data-artwork-tab-handoff"]).toBe("");
      nav.nativeFocusedElement.mockReturnValue(removedCard);
      tabRefocus();
      expect(attrs["data-artwork-tab-handoff"]).toBe("");
      // Transient null-focus gap (no .gpfocus anywhere) must keep handoff suppression active.
      focusedTabStillActive = false;
      docGpFocus = null;
      nav.takeNativeFocus.mockReturnValue(true);
      vi.advanceTimersByTime(100);
      expect(attrs["data-artwork-tab-handoff"]).toBe("");
      // Once Steam .gpfocus lands on the non-tab entry target, handoff clears cleanly.
      docGpFocus = marker;
      vi.advanceTimersByTime(200);
      expect(attrs["data-artwork-tab-handoff"]).toBeUndefined();
      nav.takeNativeFocus.mockReset();
      vi.useRealTimers();
    });

    it("stops delayed focus retries when the user moves on", () => {
      vi.useFakeTimers();
      const marker = { id: "new-tab-entry" };
      const card = { id: "old-card", isConnected: true };
      const browser = {
        ownerDocument: { activeElement: null, body: {} },
        contains: (el: unknown) => el === card,
        querySelector: (s: string) => (s === "[data-artwork-initial-focus]" ? marker : null),
      };
      const root = renderPage(props);
      hookState.refs[1].current = browser;
      const tabRefocus = hookState.effects[hookState.effects.length - 2];
      const tab = (id: string) => nodes(root).find((n) => n.props?.["data-artwork-tab"] === id)!;

      // L1/R1 starts retries, then the user D-pads to another tab before they finish.
      nav.nativeFocusedElement.mockReturnValue(card);
      root.props.onButtonDown({ detail: { button: 6 } });
      nav.nativeFocusedElement.mockReturnValue(null);
      tabRefocus();
      tab("hero").props!.onGamepadFocus({});
      nav.takeNativeFocus.mockClear();
      vi.advanceTimersByTime(600);
      expect(nav.takeNativeFocus).not.toHaveBeenCalled();

      // Once focus has settled on the target, a later move up to the tab is kept.
      const root2 = renderPage(props);
      hookState.refs[1].current = browser;
      const tabRefocus2 = hookState.effects[hookState.effects.length - 2];
      nav.nativeFocusedElement.mockReturnValue(card);
      root2.props.onButtonDown({ detail: { button: 6 } });
      nav.nativeFocusedElement.mockReturnValue(null);
      tabRefocus2();
      nav.nativeFocusedElement.mockReturnValue(marker);
      vi.advanceTimersByTime(100); // settled on the target
      nav.takeNativeFocus.mockClear();
      nav.nativeFocusedElement.mockReturnValue(null); // user leaves it; nothing pulls focus back
      vi.advanceTimersByTime(600);
      expect(nav.takeNativeFocus).not.toHaveBeenCalled();
      vi.useRealTimers();
    });

    it("drops the old slot's cards in the same render as an L1/R1 tab change", () => {
      const root = renderPage(props);
      hookState.slots[7] = [{ id: 1, url: "u", thumb: "t", animated: false, author: { name: "a" }, width: 1, height: 1 }];
      root.props.onButtonDown({ detail: { button: 6 } }); // R1
      // Otherwise the new tab's entry target is a stale card that is removed a render later.
      expect(hookState.slots[1]).toBe("wide");
      expect(hookState.slots[7]).toEqual([]);
    });
  });

  it("opens the Filter modal with X and the Change game modal with Y", () => {
    ui.showModal.mockClear();
    const root = renderPage({
      appId: 1091500,
      gameName: "Cyberpunk 2077",
      isSteamGame: true,
      savedSteamAppId: 1091500,
      unsavedSteamAppId: 1091500,
      entryBusy: false,
      onGoToSteamMatch: vi.fn(),
      onSaveMatch: vi.fn(),
    });
    root.props.onSecondaryButton();
    const filterModal = ui.showModal.mock.calls[0][0] as ReactElement<{
      initialFilter: unknown;
      officialAvailable: boolean;
      initialOfficialOnly: boolean;
    }>;
    expect(filterModal.props.initialFilter).toEqual(defaultSlotFilter("cover"));
    expect(filterModal.props.officialAvailable).toBe(true);
    expect(filterModal.props.initialOfficialOnly).toBe(false);

    root.props.onOptionsButton();
    const gameModal = ui.showModal.mock.calls[1][0] as ReactElement<{
      appId: number;
      gameName: string;
      currentGame: unknown;
      isOverride: boolean;
    }>;
    expect(gameModal.props).toMatchObject({
      appId: 1091500,
      gameName: "Cyberpunk 2077",
      currentGame: null,
      isOverride: false,
    });
  });

  it("keeps the active filter object when a settings save leaves the filter values unchanged", () => {
    ui.showModal.mockClear();
    const props = {
      appId: 1091500,
      gameName: "Cyberpunk 2077",
      isSteamGame: true,
      savedSteamAppId: 1091500,
      unsavedSteamAppId: 1091500,
      entryBusy: false,
      onGoToSteamMatch: vi.fn(),
      onSaveMatch: vi.fn(),
    };
    let root = renderPage(props);
    root.props.onSecondaryButton();
    const first = (ui.showModal.mock.calls[0][0] as ReactElement<{ initialFilter: unknown }>).props.initialFilter;
    // A save of an unrelated setting publishes freshly cloned settings, including filters.
    const snapshot = hookState.slots[0] as { settings: Record<string, unknown> };
    hookState.slots[0] = {
      ...snapshot,
      settings: { ...structuredClone(snapshot.settings), showAssetAuthor: true },
    };
    root = rerenderPage(props);
    root.props.onSecondaryButton();
    const second = (ui.showModal.mock.calls[1][0] as ReactElement<{ initialFilter: unknown }>).props.initialFilter;
    expect(second).toBe(first);
  });

  it("keeps the filter modal open and shows an error when saving the filter fails", async () => {
    ui.showModal.mockClear();
    vi.mocked(toastError).mockClear();
    ctrl.updateSlotFilter.mockResolvedValueOnce(false);
    const root = renderPage({
      appId: 1091500,
      gameName: "Cyberpunk 2077",
      isSteamGame: true,
      savedSteamAppId: 1091500,
      unsavedSteamAppId: 1091500,
      entryBusy: false,
      onGoToSteamMatch: vi.fn(),
      onSaveMatch: vi.fn(),
    });
    root.props.onSecondaryButton(); // X opens Filter
    const modal = ui.showModal.mock.calls[0][0] as ReactElement<{
      onApply: (filter: unknown, officialOnly: boolean) => Promise<boolean>;
    }>;
    await expect(modal.props.onApply(defaultSlotFilter("cover"), false)).resolves.toBe(false);
    expect(toastError).toHaveBeenCalledTimes(1);
  });

  it("clears a SteamGridDB list error when switching to Official Steam only", async () => {
    const props = {
      appId: 1091500,
      gameName: "Cyberpunk 2077",
      isSteamGame: true,
      savedSteamAppId: 1091500,
      unsavedSteamAppId: 1091500,
      entryBusy: false,
      onGoToSteamMatch: vi.fn(),
      onSaveMatch: vi.fn(),
    };
    vi.mocked(sgdbResolveGame).mockResolvedValue({
      game: { id: 1, name: "Cyberpunk 2077" },
      override: false,
    } as never);
    vi.mocked(sgdbListAssets).mockRejectedValue(new Error("list failed"));
    renderPage(props);
    for (const effect of hookState.effects) effect();
    await flushEffects();
    let root = rerenderPage(props);
    for (const effect of hookState.effects) effect();
    await flushEffects();

    root = rerenderPage(props);
    expect(hasRenderedAssetError(root, "Error: list failed")).toBe(true);
    ui.showModal.mockClear();
    ctrl.updateSlotFilter.mockResolvedValue(undefined);
    root.props.onSecondaryButton();
    const modal = ui.showModal.mock.calls[0][0] as ReactElement<{
      onApply: (filter: unknown, officialOnly: boolean) => Promise<boolean>;
    }>;
    await modal.props.onApply(defaultSlotFilter("cover"), true);
    root = rerenderPage(props);
    for (const effect of hookState.effects) effect();
    root = rerenderPage(props);

    expect(hasRenderedAssetError(root, "Error: list failed")).toBe(false);
  });

  it("keeps a SteamGridDB resolve error when changing tabs without a match", async () => {
    const props = {
      appId: 1091500,
      gameName: "Cyberpunk 2077",
      isSteamGame: true,
      savedSteamAppId: 1091500,
      unsavedSteamAppId: 1091500,
      entryBusy: false,
      onGoToSteamMatch: vi.fn(),
      onSaveMatch: vi.fn(),
    };
    vi.mocked(sgdbResolveGame).mockRejectedValue(new Error("resolve failed"));
    renderPage(props);
    for (const effect of hookState.effects) effect();
    await flushEffects();
    let root = rerenderPage(props);
    const manageTab = nodes(root).find((node) =>
      node.props?.["data-artwork-tab"] === "manage",
    );
    expect(manageTab).toBeDefined();
    manageTab!.props!.onClick();

    root = rerenderPage(props);
    for (const effect of hookState.effects) effect();
    const coverTab = nodes(root).find((node) => node.props?.["data-artwork-tab"] === "cover");
    expect(coverTab).toBeDefined();
    coverTab!.props!.onClick();
    root = rerenderPage(props);
    for (const effect of hookState.effects) effect();
    root = rerenderPage(props);

    expect(hasRenderedAssetError(root, "Error: resolve failed")).toBe(true);
  });
  it("computes LogoPositioner anchor preview styles for all corners and center", () => {
    expect(
      logoPreviewBoxStyle({ pinnedPosition: "UpperLeft", nWidthPct: 40, nHeightPct: 30 }),
    ).toMatchObject({ top: 0, left: 0, width: "40%", height: "30%" });
    expect(
      logoPreviewBoxStyle({ pinnedPosition: "CenterCenter", nWidthPct: 50, nHeightPct: 50 }),
    ).toMatchObject({ top: "50%", left: "50%", transform: "translate(-50%, -50%)" });
    expect(
      logoPreviewBoxStyle({ pinnedPosition: "BottomCenter", nWidthPct: 60, nHeightPct: 25 }),
    ).toMatchObject({ bottom: 0, left: "50%", width: "60%", height: "25%" });
  });
  it("suppresses Steam's global FocusRing overlay on official and community artwork cards", () => {
    renderPage(artworkPageProps);
    hookState.slots[2] = coverArtworkState(false);
    hookState.slots[3] = { id: 42, name: "Cyberpunk 2077" };
    hookState.slots[5] = false;
    hookState.slots[7] = [sgdbAsset(42)];
    const root = rerenderPage(artworkPageProps);
    const cards = nodes(root).filter((n) => n.props?.className?.endsWith("__card"));
    expect(cards).toHaveLength(2);
    for (const card of cards) {
      expect(card.props?.noFocusRing).toBe(true);
    }
  });
});

describe("pinArtworkHeader", () => {
  type Fake = {
    parentElement: Fake | null;
    previousElementSibling?: Fake | null;
    classList: { contains: (name: string) => boolean };
    style: Record<string, string> & { setProperty: (k: string, v: string) => void; removeProperty: (k: string) => void };
    attrs: Record<string, string>;
    setAttribute: (k: string, v: string) => void;
    removeAttribute: (k: string) => void;
    listeners: Record<string, Array<() => void>>;
    addEventListener: (type: string, fn: () => void) => void;
    removeEventListener: (type: string, fn: () => void) => void;
    dispatchScroll: () => void;
    getBoundingClientRect: () => { top: number };
    scrollTop: number;
    offsetHeight: number;
    computed: Record<string, string>;
    querySelector?: (selector: string) => Fake | null;
    ownerDocument?: unknown;
  };
  const fake = (
    parent: Fake | null,
    computed: Record<string, string> = {},
    top = 0,
    cls = "",
    offsetHeight = 50,
  ): Fake => {
    const style = {} as Fake["style"];
    style.setProperty = (k, v) => { style[k] = v; };
    style.removeProperty = (k) => { delete style[k]; };
    const listeners: Record<string, Array<() => void>> = {};
    const el: Fake = {
      parentElement: parent,
      classList: { contains: (name) => name === cls },
      style,
      attrs: {},
      setAttribute: (k, v) => { el.attrs[k] = v; },
      removeAttribute: (k) => { delete el.attrs[k]; },
      listeners,
      addEventListener: (type, fn) => { (listeners[type] ??= []).push(fn); },
      removeEventListener: (type, fn) => {
        listeners[type] = (listeners[type] ?? []).filter((item) => item !== fn);
      },
      dispatchScroll: () => {
        for (const fn of listeners.scroll ?? []) fn();
      },
      getBoundingClientRect: () => ({ top }),
      scrollTop: 0,
      offsetHeight,
      computed: {
        overflowY: "visible",
        backgroundColor: "rgba(0, 0, 0, 0)",
        paddingTop: "0px",
        paddingLeft: "0px",
        paddingRight: "0px",
        marginBottom: "0px",
        ...computed,
      },
    };
    return el;
  };
  const view = { getComputedStyle: (el: Fake) => el.computed };
  const build = (withScroller: boolean, panelBg = "rgb(26, 28, 33)", withHeader = true) => {
    const root = fake(null, { backgroundColor: "rgb(14, 20, 27)" });
    const panel = fake(root, { backgroundColor: panelBg });
    const scroller = fake(
      panel,
      withScroller
        ? { overflowY: "auto", paddingTop: "64px", paddingLeft: "24px", paddingRight: "24px" }
        : {},
      0,
    );
    const inner = fake(scroller);
    // Deliberately pass 0.95x-scaled bounding-rect coordinates (like Steam's route-enter animation)
    // to verify pinArtworkHeader uses untransformed layout metrics instead of getBoundingClientRect().
    const header = withHeader ? fake(inner, { marginBottom: "10px" }, 60.8, "DialogHeader", 28) : null;
    const body = fake(inner);
    body.previousElementSibling = header;
    const browser = fake(body);
    const tabs = fake(browser, {}, 96.9, "", 50);
    const tabList = fake(tabs, { paddingTop: "8px" }, 96.9, "", 50);
    browser.querySelector = (selector: string) =>
      selector.includes("__tab-list") ? tabList : tabs;
    browser.ownerDocument = { defaultView: view };
    return { scroller, header, browser };
  };

  it("pins the header and tabs using untransformed layout metrics, tracks scroll, and cleans up", () => {
    const { scroller, header, browser } = build(true);
    const cleanup = pinArtworkHeader(browser as unknown as HTMLElement, true);

    expect(header?.attrs["data-dm-artwork-sticky-header"]).toBe("");
    expect(browser.attrs["data-dm-artwork-no-header"]).toBeUndefined();
    expect(scroller.attrs["data-dm-artwork-header-style"]).toBe("translucent");
    expect(scroller.attrs["data-dm-artwork-scrolled"]).toBeUndefined();
    expect(scroller.style["--dm-artwork-tabs-top"]).toBe("38px");
    expect(scroller.style["--dm-artwork-pad"]).toBe("64px");
    expect(scroller.style["--dm-artwork-pad-l"]).toBe("24px");
    expect(scroller.style["--dm-artwork-pad-r"]).toBe("24px");
    expect(scroller.style["--dm-artwork-band-h"]).toBe("88px");
    expect(scroller.style["--dm-artwork-bg"]).toBe("rgb(26, 28, 33)");
    expect(scroller.style.scrollPaddingTop).toBe("180px");

    scroller.scrollTop = 40;
    scroller.dispatchScroll();
    expect(scroller.attrs["data-dm-artwork-scrolled"]).toBe("");

    scroller.scrollTop = 0;
    scroller.dispatchScroll();
    expect(scroller.attrs["data-dm-artwork-scrolled"]).toBeUndefined();

    cleanup();
    expect(header?.attrs["data-dm-artwork-sticky-header"]).toBeUndefined();
    expect(browser.attrs["data-dm-artwork-no-header"]).toBeUndefined();
    expect(scroller.attrs["data-dm-artwork-header-style"]).toBeUndefined();
    expect(scroller.attrs["data-dm-artwork-scrolled"]).toBeUndefined();
    expect(Object.keys(scroller.style).filter((k) => k.startsWith("--"))).toEqual([]);
    expect(scroller.style.scrollPaddingTop).toBe("");
    expect(scroller.listeners.scroll ?? []).toHaveLength(0);
  });

  it("uses solid mode by default and skips semi-transparent theme backgrounds for --dm-artwork-bg", () => {
    const { scroller, browser } = build(true, "rgba(26, 28, 33, 0.5)");
    const cleanup = pinArtworkHeader(browser as unknown as HTMLElement);

    expect(scroller.attrs["data-dm-artwork-header-style"]).toBe("solid");
    // Skipped translucent panel bg and fell through to the next opaque ancestor.
    expect(scroller.style["--dm-artwork-bg"]).toBe("rgb(14, 20, 27)");
    cleanup();
  });

  it("aligns headerless artwork tabs where DialogHeader sat and restores scroller padding on cleanup", () => {
    const { scroller, browser } = build(true, "rgb(26, 28, 33)", false);
    const cleanup = pinArtworkHeader(browser as unknown as HTMLElement, false);

    expect(browser.attrs["data-dm-artwork-no-header"]).toBe("");
    expect(scroller.attrs["data-dm-artwork-header-style"]).toBe("solid");
    expect(scroller.style.paddingTop).toBe("56px");
    expect(scroller.style["--dm-artwork-pad"]).toBe("56px");
    expect(scroller.style["--dm-artwork-tabs-top"]).toBe("0px");
    expect(scroller.style.scrollPaddingTop).toBe("134px");

    cleanup();
    expect(browser.attrs["data-dm-artwork-no-header"]).toBeUndefined();
    expect(scroller.style.paddingTop).toBe("");
    expect(scroller.style.scrollPaddingTop).toBe("");
  });

  it("does nothing without a scroll container", () => {
    const { header, browser } = build(false);
    pinArtworkHeader(browser as unknown as HTMLElement, true)();
    expect(header?.attrs["data-dm-artwork-sticky-header"]).toBeUndefined();
  });
});
