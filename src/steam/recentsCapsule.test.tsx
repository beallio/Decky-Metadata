import { createElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@decky/api", () => ({ callable: () => vi.fn() }));
vi.mock("@decky/ui", () => ({
  afterPatch: vi.fn(),
  findModuleChild: vi.fn(),
  findModuleExport: vi.fn(),
}));

import {
  installRecentsCapsulePatch,
  isRecentGamesCarouselProps,
  RECENTS_CAPSULE_ATTR,
  RECENTS_CAPSULE_CSS,
  RECENTS_CAPSULE_STYLE_ID,
  type RecentsCapsuleDependencies,
} from "./recentsCapsule";

const makeRecentGamesProps = (
  games: number[],
  {
    showFeaturedItem = true,
    itemWidth = 175,
    itemHeight = 314.5,
    margin = 12,
    trailingId = "GoToLibrary",
  }: {
    showFeaturedItem?: boolean;
    itemWidth?: number;
    itemHeight?: number;
    margin?: number;
    trailingId?: string;
  } = {},
) => {
  const fnGetId = (index: number) => (index === games.length ? trailingId : String(games[index]));
  const fnGetColumnWidth = (index: number) => {
    if (index === 0 && showFeaturedItem) return (690 / 215) * itemWidth;
    if (games[index] === 0) return 10;
    return itemWidth;
  };
  const fnItemRenderer = (index: number, nWidth: number, nHeight: number, nLeft: number) => {
    if (index === games.length) {
      return createElement("div", { "data-testid": "go-to-library", nWidth, nHeight });
    }
    if (games[index] === 0) {
      return createElement("div", { focusable: false, className: "FeaturedSeparator" });
    }
    return createElement("div", {
      appid: games[index],
      bFeatured: index === 0 && showFeaturedItem,
      nWidth,
      nHeight,
      nLeft,
    });
  };
  return {
    nNumItems: games.length + 1,
    nItemHeight: itemHeight,
    nItemMarginX: margin,
    fnGetId,
    fnGetColumnWidth,
    fnItemRenderer,
  };
};

const makeHomeTarget = () => {
  const target = {
    render(props: any, ref?: any) {
      /* VBC_ VirtualizedBoxCarousel forwardRef */
      return createElement("div", { ...props, ref });
    },
  };
  return target;
};

describe("isRecentGamesCarouselProps", () => {
  it("recognizes Steam's BasicGameCarousel with GoToLibrary trailing card", () => {
    expect(isRecentGamesCarouselProps(makeRecentGamesProps([100, 200]))).toBe(true);
    expect(isRecentGamesCarouselProps(makeRecentGamesProps([100]))).toBe(true);
  });

  it("ignores FavoriteFriends and empty carousels", () => {
    expect(isRecentGamesCarouselProps(makeRecentGamesProps([100, 200], { trailingId: "GoToFriends" }))).toBe(false);
    expect(isRecentGamesCarouselProps(makeRecentGamesProps([]))).toBe(false);
    expect(isRecentGamesCarouselProps({})).toBe(false);
  });
});

describe("installRecentsCapsulePatch", () => {
  const cleanups: Array<() => void> = [];
  afterEach(() => {
    while (cleanups.length > 0) cleanups.pop()?.();
  });

  const makeDeps = (
    homeTarget: any,
    overrides: Partial<RecentsCapsuleDependencies> = {},
  ): {
    deps: Partial<RecentsCapsuleDependencies>;
    runHandler: (output: any) => any;
    unpatchSpy: ReturnType<typeof vi.fn>;
  } => {
    let installedHandler: ((args: any[], output: any) => any) | undefined;
    const unpatchSpy = vi.fn(() => {
      installedHandler = undefined;
    });
    const deps: Partial<RecentsCapsuleDependencies> = {
      findModuleChild: (predicate) => (homeTarget ? predicate({ Xd: homeTarget }) : undefined),
      findModuleBySource: () => undefined,
      findSteamVar: () => undefined,
      patchHomeRenderer: (_target, handler) => {
        installedHandler = handler;
        return unpatchSpy;
      },
      getCardDocument: () => undefined,
      scheduleRetry: vi.fn(() => 1),
      cancelRetry: vi.fn(),
      ...overrides,
    };
    return {
      deps,
      runHandler: (output: any) => (installedHandler ? installedHandler([], output) : output),
      unpatchSpy,
    };
  };

  it("shrinks column 0 to portrait width and sets bFeatured=false while preserving separators", () => {
    const homeTarget = makeHomeTarget();
    const { deps, runHandler, unpatchSpy } = makeDeps(homeTarget);
    const dispose = installRecentsCapsulePatch(deps);
    cleanups.push(dispose);

    // Games list includes a FeaturedSeparator (0) at index 1.
    const rawProps = makeRecentGamesProps([570, 0, 730], { itemWidth: 175 });
    const rawOutput = homeTarget.render(rawProps);
    const patchedOutput = runHandler(rawOutput);

    expect(patchedOutput.props.fnGetColumnWidth(0)).toBe(175);
    expect(patchedOutput.props.fnGetColumnWidth(1)).toBe(10);
    expect(patchedOutput.props.fnGetColumnWidth(2)).toBe(175);
    expect(patchedOutput.props.fnGetColumnWidth(3)).toBe(175);

    const first = patchedOutput.props.fnItemRenderer(0, 175, 314.5, 0);
    expect(first.props.bFeatured).toBe(false);
    expect(first.props.appid).toBe(570);

    const separator = patchedOutput.props.fnItemRenderer(1, 10, 314.5, 187);
    expect(separator.props.focusable).toBe(false);

    const second = patchedOutput.props.fnItemRenderer(2, 175, 314.5, 209);
    expect(second.props.bFeatured).toBe(false);
    expect(second.props.appid).toBe(730);

    // Referential identity stays stable across repeated renders so PureComponent does not churn.
    const patchedAgain = runHandler(homeTarget.render(rawProps));
    expect(patchedAgain.props.fnGetColumnWidth).toBe(patchedOutput.props.fnGetColumnWidth);
    expect(patchedAgain.props.fnItemRenderer).toBe(patchedOutput.props.fnItemRenderer);

    // Works even with a single recent game.
    const singleOutput = runHandler(homeTarget.render(makeRecentGamesProps([570], { itemWidth: 160 })));
    expect(singleOutput.props.fnGetColumnWidth(0)).toBe(160);
    expect(singleOutput.props.fnItemRenderer(0, 160, 300, 0).props.bFeatured).toBe(false);

    // Teardown restores pass-through behavior on any retained wrappers and recomputes tracked grids.
    const recomputeGridSize = vi.fn();
    const updateScrollArrows = vi.fn();
    patchedOutput.props.ref?.({ m_refGrid: { recomputeGridSize }, UpdateScrollArrows: updateScrollArrows });

    dispose();
    expect(unpatchSpy).toHaveBeenCalledTimes(1);
    expect(recomputeGridSize).toHaveBeenCalledWith({ columnIndex: 0, rowIndex: 0 });
    expect(updateScrollArrows).toHaveBeenCalledTimes(1);
    expect(patchedOutput.props.fnGetColumnWidth(0)).toBeCloseTo((690 / 215) * 175);
    expect(patchedOutput.props.fnItemRenderer(0, 561, 314.5, 0).props.bFeatured).toBe(true);
  });

  it("leaves non-featured carousels (such as Play Next) and FavoriteFriends untouched", () => {
    const homeTarget = makeHomeTarget();
    const { deps, runHandler } = makeDeps(homeTarget);
    cleanups.push(installRecentsCapsulePatch(deps));

    const playNextProps = makeRecentGamesProps([10, 20], { showFeaturedItem: false, itemWidth: 175 });
    const playNextOut = runHandler(homeTarget.render(playNextProps));
    expect(playNextOut.props.fnGetColumnWidth(0)).toBe(175);
    expect(playNextOut.props.fnItemRenderer(0, 175, 314.5, 0).props.bFeatured).toBe(false);

    const friendsProps = makeRecentGamesProps([1, 2], { trailingId: "GoToFriends", itemWidth: 120 });
    const friendsRaw = homeTarget.render(friendsProps);
    const friendsOut = runHandler(friendsRaw);
    expect(friendsOut).toBe(friendsRaw);
  });

  it("patches and cleanly restores an already-mounted Home carousel even when @bind methods are non-writable", () => {
    const homeTarget = makeHomeTarget();
    const rawProps = makeRecentGamesProps([570, 730], { itemWidth: 175, margin: 12 });
    const origFnWidth = rawProps.fnGetColumnWidth;
    const origFnRenderer = rawProps.fnItemRenderer;
    const recomputeGridSize = vi.fn();
    const carousel: any = {
      props: rawProps,
      m_refGrid: { recomputeGridSize },
      UpdateScrollArrows: vi.fn(),
    };
    Object.defineProperties(carousel, {
      GetCellColumnWidth: {
        writable: false,
        configurable: false,
        value: (arg: { index: number }) =>
          carousel.props.fnGetColumnWidth(arg.index) + carousel.props.nItemMarginX,
      },
      CellRenderer: {
        writable: false,
        configurable: false,
        value: (arg: { columnIndex: number }) => {
          const w = carousel.props.fnGetColumnWidth(arg.columnIndex);
          return createElement(
            "div",
            { "data-id": carousel.props.fnGetId(arg.columnIndex) },
            carousel.props.fnItemRenderer(arg.columnIndex, w, carousel.props.nItemHeight, 0),
          );
        },
      },
    });
    const cardEl = {
      __reactFiber$test: {
        return: {
          stateNode: carousel,
        },
      },
    };
    const fakeDoc = {
      querySelectorAll: () => [cardEl],
    };

    const { deps } = makeDeps(homeTarget, { getCardDocument: () => fakeDoc });
    const dispose = installRecentsCapsulePatch(deps);
    cleanups.push(dispose);

    expect(recomputeGridSize).toHaveBeenCalledWith({ columnIndex: 0, rowIndex: 0 });
    expect(carousel.GetCellColumnWidth({ index: 0 })).toBe(175 + 12);
    expect(carousel.GetCellColumnWidth({ index: 1 })).toBe(175 + 12);

    const rendered0 = carousel.CellRenderer({ columnIndex: 0 });
    expect(rendered0.props.children.props.bFeatured).toBe(false);
    expect(rendered0.props.children.props.nWidth).toBe(175);

    dispose();
    expect(carousel.props.fnGetColumnWidth).toBe(origFnWidth);
    expect(carousel.props.fnItemRenderer).toBe(origFnRenderer);
    expect(carousel.GetCellColumnWidth({ index: 0 })).toBeCloseTo((690 / 215) * 175 + 12);
    expect(carousel.CellRenderer({ columnIndex: 0 }).props.children.props.bFeatured).toBe(true);
    expect(recomputeGridSize).toHaveBeenCalledTimes(2);
  });

  it("retries lazy VBC_ module resolution and cancels timers on dispose", () => {
    let target: { render(props: unknown, ref?: unknown): unknown } | undefined;
    const callbacks: Array<() => void> = [];
    const cancelRetry = vi.fn();
    const { deps, runHandler } = makeDeps(undefined, {
      findModuleChild: (predicate) => (target ? predicate({ Xd: target }) : undefined),
      scheduleRetry: (cb) => {
        callbacks.push(cb);
        return callbacks.length;
      },
      cancelRetry,
    });
    const dispose = installRecentsCapsulePatch(deps);
    cleanups.push(dispose);
    expect(callbacks).toHaveLength(1);

    target = makeHomeTarget();
    callbacks[0]?.();
    expect(
      runHandler(target.render(makeRecentGamesProps([570], { itemWidth: 175 }))).props.fnGetColumnWidth(0),
    ).toBe(175);

    dispose();
    expect(cancelRetry).toHaveBeenCalledWith(2);
  });

  it("patches the Home renderer found in a mounted carousel's fiber ancestors", () => {
    const homeTarget = makeHomeTarget();
    const carousel = {
      props: makeRecentGamesProps([570, 730], { itemWidth: 175 }),
      m_refGrid: { recomputeGridSize: vi.fn() },
    };
    const cardEl = {
      __reactFiber$test: {
        return: {
          stateNode: carousel,
          return: { type: homeTarget },
        },
      },
    };
    const { deps, runHandler } = makeDeps(undefined, {
      findModuleChild: () => undefined,
      findModuleBySource: () => undefined,
      findSteamVar: () => undefined,
      getCardDocument: () => ({ querySelectorAll: () => [cardEl] }),
    });
    const dispose = installRecentsCapsulePatch(deps);
    cleanups.push(dispose);

    expect(
      runHandler(homeTarget.render(makeRecentGamesProps([570], { itemWidth: 175 }))).props.fnGetColumnWidth(0),
    ).toBe(175);
  });

  it("retries mounted-carousel discovery after the card document populates", () => {
    const homeTarget = makeHomeTarget();
    const callbacks: Array<() => void> = [];
    let cards: unknown[] = [];
    const recomputeGridSize = vi.fn();
    const carousel = {
      props: makeRecentGamesProps([570, 730], { itemWidth: 175 }),
      m_refGrid: { recomputeGridSize },
    };
    const cardEl = { __reactFiber$test: { return: { stateNode: carousel } } };
    const { deps } = makeDeps(homeTarget, {
      getCardDocument: () => ({ querySelectorAll: () => cards }),
      scheduleRetry: (callback) => {
        callbacks.push(callback);
        return callbacks.length;
      },
    });
    const dispose = installRecentsCapsulePatch(deps);
    cleanups.push(dispose);
    expect(callbacks).toHaveLength(1);

    cards = [cardEl];
    callbacks[0]?.();
    expect(carousel.props.fnGetColumnWidth(0)).toBe(175);
    expect(recomputeGridSize).toHaveBeenCalledWith({ columnIndex: 0, rowIndex: 0 });
  });

  it("composes cleanly with a grid.props.cellRenderer wrapper (like libraryCompatibilityIndicators) without recursion", () => {
    const homeTarget = makeHomeTarget();
    const rawProps = makeRecentGamesProps([570, 730], { itemWidth: 175, margin: 12 });
    const recomputeGridSize = vi.fn();

    // Simulate libraryCompatibilityIndicators' grid.props + cellRenderer getter/setter retention.
    let gridProps: Record<string, any> = {};
    const wrapWithCompat = (fn: (arg: any) => any) => (arg: any) => {
      const cell = fn(arg);
      return createElement("div", { "data-compat-wrapped": true }, cell);
    };
    let compatRecord: { original: any; wrapper: any } | undefined;
    const attachCompatSetter = (propsObj: Record<string, any>) => {
      const orig = propsObj.cellRenderer;
      compatRecord = { original: orig, wrapper: wrapWithCompat(orig) };
      Object.defineProperty(propsObj, "cellRenderer", {
        configurable: true,
        enumerable: true,
        get: () => compatRecord!.wrapper,
        set: (next) => {
          if (next === compatRecord!.wrapper || typeof next !== "function") return;
          compatRecord!.original = next;
          compatRecord!.wrapper = wrapWithCompat(next);
        },
      });
    };

    const grid: any = { recomputeGridSize };
    Object.defineProperty(grid, "props", {
      configurable: true,
      enumerable: true,
      get: () => gridProps,
      set: (nextProps) => {
        gridProps = nextProps;
        attachCompatSetter(gridProps);
      },
    });

    const carousel: any = {
      props: rawProps,
      m_refGrid: grid,
      GetCellColumnWidth(arg: { index: number }) {
        return this.props.fnGetColumnWidth(arg.index) + this.props.nItemMarginX;
      },
      CellRenderer(arg: { columnIndex: number }) {
        const w = this.props.fnGetColumnWidth(arg.columnIndex);
        return createElement(
          "div",
          { "data-id": this.props.fnGetId(arg.columnIndex) },
          this.props.fnItemRenderer(arg.columnIndex, w, this.props.nItemHeight, 0),
        );
      },
      forceUpdate(cb?: () => void) {
        // React commits fresh grid props referencing this.CellRenderer and this.GetCellColumnWidth.
        grid.props = {
          cellRenderer: this.CellRenderer,
          columnWidth: this.GetCellColumnWidth,
        };
        cb?.();
      },
    };
    carousel.GetCellColumnWidth = carousel.GetCellColumnWidth.bind(carousel);
    carousel.CellRenderer = carousel.CellRenderer.bind(carousel);
    grid.props = {
      cellRenderer: carousel.CellRenderer,
      columnWidth: carousel.GetCellColumnWidth,
    };

    const cardEl = { __reactFiber$test: { return: { stateNode: carousel } } };
    const { deps } = makeDeps(homeTarget, { getCardDocument: () => ({ querySelectorAll: () => [cardEl] }) });
    const dispose = installRecentsCapsulePatch(deps);
    cleanups.push(dispose);

    expect(grid.props.columnWidth({ index: 0 })).toBe(175 + 12);
    const wrappedCell = grid.props.cellRenderer({ columnIndex: 0 });
    expect(wrappedCell.props["data-compat-wrapped"]).toBe(true);
    expect(wrappedCell.props.children.props.children.props.bFeatured).toBe(false);
    expect(wrappedCell.props.children.props.children.props.nWidth).toBe(175);

    dispose();
    expect(grid.props.columnWidth({ index: 0 })).toBeCloseTo((690 / 215) * 175 + 12);
    const restoredCell = grid.props.cellRenderer({ columnIndex: 0 });
    expect(restoredCell.props["data-compat-wrapped"]).toBe(true);
    expect(restoredCell.props.children.props.children.props.bFeatured).toBe(true);
  });

  it("drops unmounted carousels from tracking so cleanup does not refresh stale instances", () => {
    const homeTarget = makeHomeTarget();
    const rawProps = makeRecentGamesProps([570, 730], { itemWidth: 175, margin: 12 });

    // 1. DOM-discovered mounted carousel that later unmounts via componentWillUnmount.
    const discoveredRecompute = vi.fn();
    const discoveredForceUpdate = vi.fn((cb?: () => void) => cb?.());
    const origUnmount = vi.fn();
    const origFnWidth = rawProps.fnGetColumnWidth;
    const origFnRenderer = rawProps.fnItemRenderer;
    const discoveredCarousel: any = {
      props: rawProps,
      m_refGrid: { recomputeGridSize: discoveredRecompute },
      forceUpdate: discoveredForceUpdate,
      componentWillUnmount: origUnmount,
      GetCellColumnWidth(arg: { index: number }) {
        return this.props.fnGetColumnWidth(arg.index) + this.props.nItemMarginX;
      },
      CellRenderer(arg: { columnIndex: number }) {
        const w = this.props.fnGetColumnWidth(arg.columnIndex);
        return createElement(
          "div",
          { "data-id": this.props.fnGetId(arg.columnIndex) },
          this.props.fnItemRenderer(arg.columnIndex, w, this.props.nItemHeight, 0),
        );
      },
    };
    const cardEl = { __reactFiber$test: { return: { stateNode: discoveredCarousel } } };

    const { deps, runHandler } = makeDeps(homeTarget, {
      getCardDocument: () => ({ querySelectorAll: () => [cardEl] }),
    });
    const dispose = installRecentsCapsulePatch(deps);
    cleanups.push(dispose);

    // 2. Ref-tracked carousel that later unmounts through its hook and ref(null).
    const refRecompute = vi.fn();
    const refUpdateArrows = vi.fn();
    const hostRef = vi.fn();
    const patchedOutput = runHandler(homeTarget.render(rawProps, hostRef));
    const refCarousel = {
      componentWillUnmount: vi.fn(),
      m_refGrid: { recomputeGridSize: refRecompute },
      UpdateScrollArrows: refUpdateArrows,
    };
    patchedOutput.props.ref(refCarousel);
    expect(hostRef).toHaveBeenLastCalledWith(refCarousel);

    // Unmount both before dispose().
    discoveredCarousel.componentWillUnmount();
    expect(origUnmount).toHaveBeenCalledTimes(1);
    expect(discoveredCarousel.props.fnGetColumnWidth).toBe(origFnWidth);
    expect(discoveredCarousel.props.fnItemRenderer).toBe(origFnRenderer);
    expect(discoveredCarousel.componentWillUnmount).toBe(origUnmount);

    refCarousel.componentWillUnmount();
    patchedOutput.props.ref(null);
    expect(hostRef).toHaveBeenLastCalledWith(null);

    discoveredForceUpdate.mockClear();
    discoveredRecompute.mockClear();
    refRecompute.mockClear();
    refUpdateArrows.mockClear();

    dispose();
    expect(discoveredForceUpdate).not.toHaveBeenCalled();
    expect(discoveredRecompute).not.toHaveBeenCalled();
    expect(refRecompute).not.toHaveBeenCalled();
    expect(refUpdateArrows).not.toHaveBeenCalled();
  });

  it("resolves Steam's Vite/Rolldown forwardRef carousel via findSteamVar when VBC_ is delegated to a helper", () => {
    const viteTarget = {
      render(props: any, ref?: any) {
        const { name, initialColumn, fnOnFocusedColumnChange } = props;
        const [focusedColumn, setFocusedColumn] = [initialColumn ?? 0, () => undefined];
        void name;
        void fnOnFocusedColumnChange;
        return createElement("div", { ...props, ref, focusedColumn, setFocusedColumn });
      },
    };
    const { deps, runHandler } = makeDeps(undefined, {
      findModuleChild: () => undefined,
      findModuleBySource: () => undefined,
      findSteamVar: (predicate) => (predicate(viteTarget) ? viteTarget : undefined),
    });
    const dispose = installRecentsCapsulePatch(deps);
    cleanups.push(dispose);

    const rawProps = makeRecentGamesProps([1942280, 460810], { itemWidth: 134, margin: 12 });
    const patchedOutput = runHandler(viteTarget.render(rawProps));
    expect(patchedOutput.props.fnGetColumnWidth(0)).toBe(134);
    expect(patchedOutput.props.fnItemRenderer(0, 134, 314.5, 0).props.bFeatured).toBe(false);
  });

  it("keeps Recent Games tracked when Play Next shares its function ref", () => {
    const homeTarget = makeHomeTarget();
    const sharedRef = vi.fn();
    const recentAttrs = new Map<string, string>();
    const recentContainer = {
      setAttribute: (name: string, value: string) => recentAttrs.set(name, value),
      getAttribute: (name: string) => recentAttrs.get(name) ?? null,
      removeAttribute: (name: string) => recentAttrs.delete(name),
    };
    const playNextAttrs = new Map<string, string>();
    const playNextContainer = {
      setAttribute: (name: string, value: string) => playNextAttrs.set(name, value),
      getAttribute: (name: string) => playNextAttrs.get(name) ?? null,
      removeAttribute: (name: string) => playNextAttrs.delete(name),
    };
    const { deps, runHandler } = makeDeps(homeTarget);
    const dispose = installRecentsCapsulePatch(deps);
    cleanups.push(dispose);

    const recentOut = runHandler(homeTarget.render(makeRecentGamesProps([570, 730]), sharedRef));
    const recentRecompute = vi.fn();
    const originalUnmount = vi.fn();
    const recentCarousel = {
      props: recentOut.props,
      m_refContainer: { current: recentContainer },
      m_refGrid: { recomputeGridSize: recentRecompute },
      componentWillUnmount: originalUnmount,
    };
    recentOut.props.ref(recentCarousel);
    const recentUnmountHook = recentCarousel.componentWillUnmount;

    const playNextOut = runHandler(
      homeTarget.render(makeRecentGamesProps([10, 20], { showFeaturedItem: false }), sharedRef),
    );
    const playNextCarousel = {
      props: playNextOut.props,
      m_refContainer: { current: playNextContainer },
      m_refGrid: { recomputeGridSize: vi.fn() },
    };
    playNextOut.props.ref(playNextCarousel);

    expect(recentContainer.getAttribute(RECENTS_CAPSULE_ATTR)).toBe("1");
    expect(recentCarousel.componentWillUnmount).toBe(recentUnmountHook);
    expect(sharedRef).toHaveBeenNthCalledWith(1, recentCarousel);
    expect(sharedRef).toHaveBeenNthCalledWith(2, playNextCarousel);

    dispose();
    expect(recentRecompute).toHaveBeenCalledWith({ columnIndex: 0, rowIndex: 0 });
    expect(recentContainer.getAttribute(RECENTS_CAPSULE_ATTR)).toBeNull();
    expect(recentCarousel.componentWillUnmount).toBe(originalUnmount);
  });

  it("marks only featured Recent Games carousel containers, preserves markers across sibling carousels, matches only card 0 media, and cleans up on unmount/dispose", () => {
    const homeTarget = makeHomeTarget();
    const styles: any[] = [];
    const fakeDoc: any = {
      head: {
        appendChild: (node: any) => {
          styles.push(node);
          return node;
        },
      },
      getElementById: (id: string) => styles.find((s) => s.id === id) ?? null,
      createElement: (tag: string) => ({
        tagName: tag.toUpperCase(),
        id: "",
        textContent: "",
        remove() {
          const idx = styles.indexOf(this);
          if (idx >= 0) styles.splice(idx, 1);
        },
      }),
    };
    type FakeEl = {
      tag: string;
      attrs: Map<string, string>;
      children: FakeEl[];
      parent: FakeEl | null;
      ownerDocument: any;
      setAttribute: (k: string, v: string) => void;
      getAttribute: (k: string) => string | null;
      removeAttribute: (k: string) => void;
    };
    const makeEl = (tag: string, initAttrs: Record<string, string> = {}, children: FakeEl[] = []): FakeEl => {
      const attrs = new Map<string, string>(Object.entries(initAttrs));
      const el: FakeEl = {
        tag,
        attrs,
        children,
        parent: null,
        ownerDocument: fakeDoc,
        setAttribute: (k: string, v: string) => attrs.set(k, v),
        getAttribute: (k: string) => attrs.get(k) ?? null,
        removeAttribute: (k: string) => attrs.delete(k),
      };
      for (const child of children) child.parent = el;
      return el;
    };

    // Minimal matcher for the injected CSS selector (tag, [a="v"], [a*="v"], descendant, >).
    const matchesSimple = (el: FakeEl, simple: string): boolean => {
      const tagMatch = simple.match(/^[a-z]+/i);
      if (tagMatch && el.tag.toLowerCase() !== tagMatch[0].toLowerCase()) return false;
      for (const [, name, op, val] of simple.matchAll(/\[([^\]=*]+)([*]?=)"([^"]*)"\]/g)) {
        const actual = el.getAttribute(name);
        if (actual === null) return false;
        if (op === "=" && actual !== val) return false;
        if (op === "*=" && !actual.includes(val)) return false;
      }
      return true;
    };
    const matchesSelector = (el: FakeEl, selector: string): boolean => {
      const tokens = selector.trim().split(/\s+/);
      const step = (node: FakeEl | null, idx: number): boolean => {
        if (!node || idx < 0) return false;
        const tok = tokens[idx];
        if (!matchesSimple(node, tok)) return false;
        if (idx === 0) return true;
        if (tokens[idx - 1] === ">") {
          return step(node.parent, idx - 2);
        }
        let anc = node.parent;
        while (anc) {
          if (step(anc, idx - 1)) return true;
          anc = anc.parent;
        }
        return false;
      };
      return step(el, tokens.length - 1);
    };
    const allElements = (root: FakeEl): FakeEl[] => [root, ...root.children.flatMap(allElements)];

    const { deps, runHandler } = makeDeps(homeTarget, { getCardDocument: () => fakeDoc });
    const dispose = installRecentsCapsulePatch(deps);
    cleanups.push(dispose);

    // 1. Featured Recent Games carousel (no original ref) gets marked and injects the scoped style.
    const recentProps = makeRecentGamesProps([1942280, 460810], { itemWidth: 134, margin: 12 });
    const recentOut = runHandler(homeTarget.render(recentProps));
    const card0Media = makeEl("div", { style: "width: 134px; height: 253px" }, [
      makeEl("div", { style: "height: 201px" }),
    ]);
    const card0Label = makeEl("div", { class: "label" });
    const card1Media = makeEl("div", { style: "width: 134px; height: 253px" });
    const recentContainer = makeEl("div", {}, [
      makeEl("div", { role: "listitem", "aria-posinset": "1" }, [
        makeEl("div", {}, [card0Label, card0Media]),
      ]),
      makeEl("div", { role: "listitem", "aria-posinset": "2" }, [
        makeEl("div", {}, [card1Media]),
      ]),
    ]);
    const recentCarousel: any = {
      props: recentOut.props,
      m_refContainer: { current: recentContainer },
      m_refGrid: { recomputeGridSize: vi.fn() },
      componentWillUnmount: vi.fn(),
    };
    recentOut.props.ref(recentCarousel);
    expect(recentContainer.getAttribute(RECENTS_CAPSULE_ATTR)).toBe("1");
    expect(styles).toHaveLength(1);
    expect(styles[0].id).toBe(RECENTS_CAPSULE_STYLE_ID);
    expect(styles[0].textContent).toBe(RECENTS_CAPSULE_CSS);

    // 2. Mounting a second no-ref carousel (Play Next) must NOT strip Recent Games' marker.
    const playNextProps = makeRecentGamesProps([10, 20], { showFeaturedItem: false, itemWidth: 134 });
    const playNextOut = runHandler(homeTarget.render(playNextProps));
    const playNextCard0Media = makeEl("div", { style: "width: 134px; height: 253px" });
    const playNextContainer = makeEl("div", {}, [
      makeEl("div", { role: "listitem", "aria-posinset": "1" }, [
        makeEl("div", {}, [playNextCard0Media]),
      ]),
    ]);
    const playNextCarousel: any = {
      props: playNextOut.props,
      m_refContainer: { current: playNextContainer },
      m_refGrid: { recomputeGridSize: vi.fn() },
    };
    playNextOut.props.ref(playNextCarousel);
    expect(playNextContainer.getAttribute(RECENTS_CAPSULE_ATTR)).toBeNull();
    expect(recentContainer.getAttribute(RECENTS_CAPSULE_ATTR)).toBe("1");

    // 3. The actual CSS selector in the injected <style> matches ONLY card 0's media container.
    const selector = styles[0].textContent.split("{")[0].trim();
    const matched = [
      ...allElements(recentContainer),
      ...allElements(playNextContainer),
    ].filter((el) => matchesSelector(el, selector));
    expect(matched).toEqual([card0Media]);
    expect(styles[0].textContent).toContain("transform-origin: left bottom;");

    // 4. Unmounting via componentWillUnmount removes the marker BEFORE dispose().
    recentCarousel.componentWillUnmount();
    expect(recentContainer.getAttribute(RECENTS_CAPSULE_ATTR)).toBeNull();

    // 5. Unmounting a ref-tracked carousel through its hook removes the marker before ref(null).
    const hostRef = vi.fn();
    const refOut = runHandler(homeTarget.render(recentProps, hostRef));
    const refContainer = makeEl("div");
    const refCarousel: any = {
      props: refOut.props,
      m_refContainer: { current: refContainer },
      m_refGrid: { recomputeGridSize: vi.fn() },
    };
    refOut.props.ref(refCarousel);
    expect(refContainer.getAttribute(RECENTS_CAPSULE_ATTR)).toBe("1");
    refCarousel.componentWillUnmount();
    refOut.props.ref(null);
    expect(refContainer.getAttribute(RECENTS_CAPSULE_ATTR)).toBeNull();

    // 6. Dispose cleans up any still-mounted container markers and removes the injected <style>.
    const liveContainer = makeEl("div");
    recentOut.props.ref({
      props: recentOut.props,
      m_refContainer: { current: liveContainer },
      m_refGrid: { recomputeGridSize: vi.fn() },
    });
    expect(liveContainer.getAttribute(RECENTS_CAPSULE_ATTR)).toBe("1");
    dispose();
    expect(liveContainer.getAttribute(RECENTS_CAPSULE_ATTR)).toBeNull();
    expect(styles).toHaveLength(0);
  });
});
