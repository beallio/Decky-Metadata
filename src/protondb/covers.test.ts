import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const native = vi.hoisted(() => ({
  findClassModule: vi.fn(),
  createRootRender: vi.fn(),
  createRootUnmount: vi.fn(),
  doc: null as unknown as Document | null,
  settings: {
    enabled: true,
    home: true,
    library: true,
    gameView: true,
    store: true,
    focusOnly: false,
    coverPosition: "top-left" as "bottom-left" | "top-left" | "top-right",
  },
  ratings: new Map<number, { tier: "platinum" | "gold" | null; status?: string; updatedAt?: number }>(),
  ratingListeners: new Map<number, Set<() => void>>(),
  settingsListeners: new Set<() => void>(),
  getNativeOverview: vi.fn(),
  mutationCallback: null as ((covers: Element[]) => void) | null,
}));

vi.mock("@decky/ui", () => ({
  afterPatch: vi.fn(),
  createModuleMapping: () =>
    new Map([
      [
        "react-dom-client",
        {
          createRoot: () => ({
            render: native.createRootRender,
            unmount: native.createRootUnmount,
          }),
        },
      ],
    ]),
  findClassModule: native.findClassModule,
  findInReactTree: vi.fn(),
  Router: {
    WindowStore: {
      GamepadUIMainWindowInstance: {
        m_history: { location: { pathname: "/library/tab/AllApps" } },
      },
    },
  },
}));
vi.mock("@decky/api", () => ({ fetchNoCors: vi.fn() }));
vi.mock("react-dom", () => ({
  createPortal: (node: unknown, container: unknown, key: string) => ({ node, container, key }),
  flushSync: (render: () => void) => render(),
}));
vi.mock("../backend", () => ({
  getProtonDbBadgeSettings: vi.fn(),
  getProviderCache: vi.fn(),
  putProtonDbCache: vi.fn(),
  setProtonDbBadgeSettings: vi.fn(),
}));
vi.mock("../steam/nativeCssClasses", () => ({ getNativeCssClass: () => undefined, subscribeNativeCssClasses: () => () => {} }));
vi.mock("../steam/steamUiHost", () => ({
  findSteamUiDocumentMatch: () => native.doc ?? undefined,
}));
vi.mock("../steam/core", () => ({
  getNativeOverview: (...args: unknown[]) => native.getNativeOverview(...args),
  getOverview: () => undefined,
  isNativeNonSteamShortcut: () => false,
  metadataCache: {},
  subscribeMetadataMatchChanges: () => () => {},
}));
vi.mock("./controller", () => ({
  protonDbBadgeController: {
    getSnapshot: () => ({ effectiveEnabled: true, settings: native.settings }),
    subscribe: (cb: () => void) => {
      native.settingsListeners.add(cb);
      return () => native.settingsListeners.delete(cb);
    },
    getRating: (id: number) => native.ratings.get(id) ?? { tier: null },
    subscribeRating: (id: number, cb: () => void) => {
      let set = native.ratingListeners.get(id);
      if (!set) {
        set = new Set();
        native.ratingListeners.set(id, set);
      }
      set.add(cb);
      return () => set?.delete(cb);
    },
  },
}));

import { resetCoverClassModuleCacheForTests } from "../steam/coverOverlay";
import { buildCoverSelectors, installProtonDbCoverBadges } from "./covers";

beforeEach(() => {
  native.findClassModule.mockReset();
  native.createRootRender.mockReset();
  native.createRootUnmount.mockReset();
  native.getNativeOverview.mockReset();
  native.doc = null;
  native.ratings.clear();
  native.ratingListeners.clear();
  native.settingsListeners.clear();
  native.settings.coverPosition = "top-left";
  resetCoverClassModuleCacheForTests();
});

afterEach(() => vi.useRealTimers());

describe("ProtonDB cover selectors", () => {
  it("keeps classic selectors on a miss and retries when the library classes appear", () => {
    native.findClassModule.mockReturnValueOnce(undefined).mockReturnValue({
      LibraryItemBox: "_8yMpZzQWXLQ-",
      Draggable: "E6FHi-jyiIw-",
      LibraryItemIcons: "Hlk3M-NVptM-",
      LibraryItemOverlayInnerArea: "_2lU-ntI3l8M-",
    });

    const classic = buildCoverSelectors();
    expect(classic.cover).toBe("._1pwP4eeP1zQD7PEgmsep0W");
    expect(classic.footer).toBe("._3BPFqWN5T-x8njyrRYM1CX");
    expect(classic.overlay).toBe("._2GRcKrPZsMSF6glMPRMZei");

    const resolved = buildCoverSelectors();
    expect(native.findClassModule).toHaveBeenCalledTimes(2);
    expect(resolved.cover).toBe(".E6FHi-jyiIw-, ._1pwP4eeP1zQD7PEgmsep0W");
    expect(resolved.footer).toBe(".Hlk3M-NVptM-, ._3BPFqWN5T-x8njyrRYM1CX");
    expect(resolved.overlay).toBe("._2lU-ntI3l8M-, ._2GRcKrPZsMSF6glMPRMZei");
    expect(resolved.css).toContain("._8yMpZzQWXLQ-.gpfocus");
    expect(resolved.css).toContain("contain:layout style paint");
    expect(resolved.css).toContain("transition:opacity .18s cubic-bezier(0,.73,.48,1)");
  });

  it("defers DOM host mounting until a tier resolves, mounts top corners on overlay instead of footer, and skips repeated overview reads", async () => {
    vi.useFakeTimers();
    const makeContainer = () => {
      const children: any[] = [];
      const el: any = {
        isConnected: true,
        children,
        prepend(child: any) {
          if (child.parentElement && child.parentElement !== el) {
            const idx = child.parentElement.children.indexOf(child);
            if (idx >= 0) child.parentElement.children.splice(idx, 1);
          }
          child.parentElement = el;
          children.unshift(child);
        },
        appendChild(child: any) {
          child.parentElement = el;
          children.push(child);
          return child;
        },
        remove() {
          if (!el.parentElement) return;
          const idx = el.parentElement.children.indexOf(el);
          if (idx >= 0) el.parentElement.children.splice(idx, 1);
          el.parentElement = null;
        },
      };
      return el;
    };

    const overlay = makeContainer();
    const footer = makeContainer();
    footer.closest = (sel: string) => (sel.includes("_2GRcKrPZsMSF6glMPRMZei") ? overlay : null);
    let observerCb: ((records: MutationRecord[]) => void) | null = null;
    const fakeDoc: any = {
      head: makeContainer(),
      body: makeContainer(),
      defaultView: {
        MutationObserver: class {
          constructor(cb: (records: MutationRecord[]) => void) {
            observerCb = cb;
          }
          observe() {}
          disconnect() {}
        },
      },
      createElement: () => makeContainer(),
      querySelectorAll: () => [cover],
    };
    let shownAppId = "440";
    const cover: any = {
      nodeType: 1,
      isConnected: true,
      ownerDocument: fakeDoc,
      classList: { contains: () => false },
      childElementCount: 1,
      closest: (sel: string) => {
        if (sel === "[data-id]") return { getAttribute: () => shownAppId };
        if (sel.includes("_1pwP4eeP1zQD7PEgmsep0W")) return cover;
        return null;
      },
      querySelector: (sel: string) => {
        if (sel.includes("_3BPFqWN5T-x8njyrRYM1CX")) return footer;
        if (sel.includes("_2GRcKrPZsMSF6glMPRMZei")) return overlay;
        return null;
      },
      contains: (node: unknown) => node === overlay || node === footer,
    };

    native.doc = fakeDoc;
    native.getNativeOverview.mockReturnValue({ appid: 440, app_type: 1, display_name: "TF2" });
    native.ratings.set(440, { tier: null });

    const dispose = installProtonDbCoverBadges();
    await Promise.resolve();

    // Unresolved tier -> zero empty DOM hosts mounted in either overlay or footer.
    expect(overlay.children).toHaveLength(0);
    expect(footer.children).toHaveLength(0);
    expect(native.getNativeOverview).toHaveBeenCalledTimes(2); // 1 in reconcile + 1 in getResolvedProtonDbAppId

    // Repeated mutation on the same cover does not re-read overview.
    observerCb?.([{ type: "attributes", target: cover, addedNodes: [], removedNodes: [] } as unknown as MutationRecord]);
    await Promise.resolve();
    expect(native.getNativeOverview).toHaveBeenCalledTimes(2);

    // Scrolling reuses the cover for the next game: the passed game is never looked up.
    native.getNativeOverview.mockImplementation((appid: number) => ({ appid, app_type: 1, display_name: "Game" }));
    const change = () => observerCb?.([{ type: "attributes", target: cover, addedNodes: [], removedNodes: [] } as unknown as MutationRecord]);
    shownAppId = "570";
    await vi.advanceTimersByTimeAsync(200);
    change();
    await vi.advanceTimersByTimeAsync(200);
    expect(native.ratingListeners.size).toBe(0);
    await vi.advanceTimersByTimeAsync(100);
    expect(Array.from(native.ratingListeners.keys())).toEqual([570]);

    // A saved rating does not wait.
    native.ratings.set(440, { tier: "gold", status: "ready", updatedAt: Date.now() });
    shownAppId = "440";
    change();
    await vi.advanceTimersByTimeAsync(0);
    expect(native.ratingListeners.get(440)?.size).toBe(1);
    expect(overlay.children).toHaveLength(1);
    expect(native.ratingListeners.get(570)?.size).toBe(0);

    // Tier resolves -> mounts host on overlay (NOT Steam's blurred footer) for top-left.
    native.ratings.set(440, { tier: "platinum" });
    for (const cb of native.ratingListeners.get(440) ?? []) cb();
    await Promise.resolve();
    expect(overlay.children).toHaveLength(1);
    expect(footer.children).toHaveLength(0);

    // Switching position to bottom-left moves host into footer cleanly.
    native.settings.coverPosition = "bottom-left";
    for (const cb of native.settingsListeners) cb();
    await Promise.resolve();
    expect(overlay.children).toHaveLength(0);
    expect(footer.children).toHaveLength(1);

    dispose();
  });
});
