import { describe, expect, it, vi } from "vitest";

const steam = vi.hoisted(() => ({
  router: {} as { WindowStore?: unknown },
  documents: [] as unknown[],
}));

vi.mock("@decky/ui", () => ({
  createModuleMapping: () => new Map(),
  findClassModule: () => undefined,
  Router: steam.router,
}));
vi.mock("./nativeCssClasses", () => ({ getNativeCssClass: () => undefined }));
vi.mock("./steamUiHost", () => ({
  findSteamUiDocumentMatch: (finder: (doc: unknown) => unknown) =>
    steam.documents.map(finder).find((match) => match !== undefined),
}));

import { findBigPictureCoverDocument, subscribeCoverMutations } from "./coverOverlay";

type FakeElement = {
  nodeType: number;
  classList: { contains: (cls: string) => boolean };
  childElementCount: number;
  closest: (selector: string) => FakeElement | null;
  querySelectorAll: ReturnType<typeof vi.fn>;
};

const makeElement = (opts: {
  classes?: string[];
  closestCover?: FakeElement | null;
  closestIgnored?: boolean;
  descendantCovers?: FakeElement[];
} = {}): FakeElement => {
  const classes = new Set(opts.classes ?? []);
  const descendants = opts.descendantCovers ?? [];
  const el: FakeElement = {
    nodeType: 1,
    classList: { contains: (cls: string) => classes.has(cls) },
    childElementCount: descendants.length,
    closest: (selector: string) => {
      if (selector === ".cover") return opts.closestCover ?? (classes.has("cover") ? el : null);
      if (opts.closestIgnored) return el;
      for (const cls of classes) {
        if (selector === `.${cls}`) return el;
      }
      return null;
    },
    querySelectorAll: vi.fn(() => descendants),
  };
  return el;
};

describe("findBigPictureCoverDocument", () => {
  const makeDocument = (title: string, hasCover = false) => ({
    querySelector: (selector: string) =>
      selector === "title" ? { textContent: title } : hasCover && selector === ".cover" ? {} : null,
  });

  it("keeps the main window on pages without covers when Steam translates its title", () => {
    const shared = makeDocument("SharedJSContext");
    const main = makeDocument("Steam 大屏幕模式");
    steam.documents = [shared, main];
    steam.router.WindowStore = { GamepadUIMainWindowInstance: { m_BrowserWindow: { document: main } } };
    expect(findBigPictureCoverDocument(".cover")).toBe(main);
  });

  it("falls back to a window with covers when there is no Gaming Mode window", () => {
    const covers = makeDocument("Steam", true);
    steam.documents = [makeDocument("SharedJSContext"), covers];
    steam.router.WindowStore = undefined;
    expect(findBigPictureCoverDocument(".cover")).toBe(covers);
    steam.documents = [makeDocument("SharedJSContext")];
    expect(findBigPictureCoverDocument(".cover")).toBeNull();
  });
});

describe("subscribeCoverMutations", () => {
  it("incrementally scans addedNodes without querying large ancestor targets, prunes removals, and ignores host mutations", () => {
    let observerCallback: ((records: MutationRecord[]) => void) | null = null;
    let frameCallback: (() => void) | null = null;
    const disconnect = vi.fn();

    class FakeMutationObserver {
      constructor(cb: (records: MutationRecord[]) => void) {
        observerCallback = cb;
      }
      observe = vi.fn();
      disconnect = disconnect;
    }

    const fakeDoc = {
      body: makeElement(),
      defaultView: {
        MutationObserver: FakeMutationObserver,
        requestAnimationFrame: vi.fn((cb: () => void) => {
          frameCallback = cb;
          return 1;
        }),
        cancelAnimationFrame: vi.fn(),
      },
    } as unknown as Document;

    const received: Element[][] = [];
    const unsubscribe = subscribeCoverMutations(
      fakeDoc,
      ".cover",
      ["host-a", "host-b"],
      (covers) => received.push(covers),
    );

    const existingCover = makeElement({ classes: ["cover"] });
    const gridContainer = makeElement({ descendantCovers: [existingCover] });
    const newCover = makeElement({ classes: ["cover"] });
    const newRow = makeElement({ descendantCovers: [newCover] });

    // Adding a row to the grid should only scan the added row, not gridContainer.
    observerCallback!([
      {
        type: "childList",
        target: gridContainer,
        addedNodes: [newRow],
        removedNodes: [],
      } as unknown as MutationRecord,
    ]);
    expect(gridContainer.querySelectorAll).not.toHaveBeenCalled();
    expect(newRow.querySelectorAll).toHaveBeenCalledWith(".cover");
    expect(frameCallback).not.toBeNull();
    frameCallback!();
    frameCallback = null;
    expect(received).toEqual([[newCover as unknown as Element]]);

    // Removing a non-ignored row schedules a prune flush without querying removed subtrees.
    const removedRow = makeElement({ descendantCovers: [existingCover] });
    observerCallback!([
      {
        type: "childList",
        target: gridContainer,
        addedNodes: [],
        removedNodes: [removedRow],
      } as unknown as MutationRecord,
    ]);
    expect(removedRow.querySelectorAll).not.toHaveBeenCalled();
    expect(frameCallback).not.toBeNull();
    frameCallback!();
    frameCallback = null;
    expect(received).toEqual([[newCover as unknown as Element], []]);

    // Mutations inside either ignored host class do not schedule a frame.
    const ignoredHost = makeElement({ classes: ["host-b"] });
    observerCallback!([
      {
        type: "childList",
        target: gridContainer,
        addedNodes: [ignoredHost],
        removedNodes: [ignoredHost],
      } as unknown as MutationRecord,
    ]);
    expect(frameCallback).toBeNull();

    unsubscribe();
    expect(disconnect).toHaveBeenCalledTimes(1);
  });
});
