import { createModuleMapping, findClassModule, Router } from "@decky/ui";
import type { ReactNode } from "react";
import { getNativeCssClass } from "./nativeCssClasses";
import { findSteamUiDocumentMatch } from "./steamUiHost";
import { coverSurfaceForPath, type CoverSurface } from "./coverSurface";

export { coverSurfaceForPath, type CoverSurface };

export type NativeRoot = { render(children: ReactNode): void; unmount(): void };
export type NativeRootCreator = (container: HTMLElement) => NativeRoot;

// Classic classes are the stable fallback when neither the runtime module nor
// CSS Loader translations resolve.
export const CLASSIC_BOX_CLASS = "WYgDg9NyCcMIVuMyZ_NBC";
export const CLASSIC_COVER_CLASS = "_1pwP4eeP1zQD7PEgmsep0W";
export const CLASSIC_FOOTER_CLASS = "_3BPFqWN5T-x8njyrRYM1CX";
export const CLASSIC_OVERLAY_CLASS = "_2GRcKrPZsMSF6glMPRMZei";

const APP_ID_FROM_SRC = /\/(?:assets|customimages)\/(\d+)/;

type CoverClassModule = {
  LibraryItemBox?: string;
  Draggable?: string;
  LibraryItemIcons?: string;
  LibraryItemOverlayInnerArea?: string;
};

export type ResolvedCoverClasses = {
  boxClasses: string[];
  coverClasses: string[];
  cover: string;
  footer: string;
  overlay: string;
};

let libraryClassModule: CoverClassModule | undefined;

const getLibraryClassModule = (): CoverClassModule | undefined => {
  if (!libraryClassModule) {
    try {
      const found = findClassModule((module) => module.LibraryItemBox && module.LibraryItemIcons);
      if (found && typeof found === "object") libraryClassModule = found as CoverClassModule;
    } catch {
      // Steam's class registry may not be ready yet; retry on the next build.
    }
  }
  return libraryClassModule;
};

const uniqueStrings = (values: Array<string | undefined>): string[] =>
  Array.from(new Set(values.filter((value): value is string => Boolean(value))));

const classSelector = (classes: Array<string | undefined>): string =>
  uniqueStrings(classes).map((value) => `.${value}`).join(", ");

export const resolveCoverClasses = (): ResolvedCoverClasses => {
  const moduleClasses = getLibraryClassModule();
  const boxClasses = uniqueStrings([
    moduleClasses?.LibraryItemBox,
    getNativeCssClass("libraryItemBox"),
    CLASSIC_BOX_CLASS,
  ]);
  const coverClasses = uniqueStrings([
    moduleClasses?.Draggable,
    getNativeCssClass("libraryItemDraggable"),
    CLASSIC_COVER_CLASS,
  ]);
  const footerClasses = [
    moduleClasses?.LibraryItemIcons,
    getNativeCssClass("libraryItemIcons"),
    CLASSIC_FOOTER_CLASS,
  ];
  const overlayClasses = [
    moduleClasses?.LibraryItemOverlayInnerArea,
    getNativeCssClass("libraryItemOverlayInnerArea"),
    CLASSIC_OVERLAY_CLASS,
  ];
  return {
    boxClasses,
    coverClasses,
    cover: classSelector(coverClasses),
    footer: classSelector(footerClasses),
    overlay: classSelector(overlayClasses),
  };
};

export const buildCoverFocusSelector = (
  resolved: Pick<ResolvedCoverClasses, "boxClasses" | "coverClasses">,
  targetClass: string,
): string =>
  [
    ...resolved.boxClasses.map((box) => `.${box}.gpfocus .${targetClass}`),
    ...resolved.coverClasses.flatMap((cover) => [
      `.${cover}.gpfocuswithin .${targetClass}`,
      `.${cover}:focus-within .${targetClass}`,
      `.${cover}:hover .${targetClass}`,
    ]),
  ].join(",\n");

export const currentCoverSurface = (): CoverSurface | null => {
  const mainWindow = Router.WindowStore?.GamepadUIMainWindowInstance as unknown as {
    m_history?: { location?: { pathname?: string } };
  } | undefined;
  return coverSurfaceForPath(mainWindow?.m_history?.location?.pathname);
};

export const appIdFromCover = (cover: Element): number | null => {
  const tileId = cover.closest("[data-id]")?.getAttribute("data-id");
  const imageId = cover.querySelector("img")?.getAttribute("src")?.match(APP_ID_FROM_SRC)?.[1];
  const id = Number(tileId || imageId);
  return Number.isSafeInteger(id) && id > 0 && id <= 0xffffffff ? id : null;
};

export const resolveNativeCreateRoot = (): NativeRootCreator => {
  const creators = new Set<NativeRootCreator>();
  for (const module of createModuleMapping((value) => typeof value?.createRoot === "function").values()) {
    creators.add(module.createRoot);
  }
  if (creators.size !== 1) {
    throw new Error(`Expected one native React createRoot export; found ${creators.size}`);
  }
  return creators.values().next().value as NativeRootCreator;
};

export const findBigPictureCoverDocument = (coverSelector: string): Document | null =>
  findSteamUiDocumentMatch((candidate) =>
    candidate.querySelector("title")?.textContent === "Steam Big Picture Mode" ||
    candidate.querySelector(coverSelector)
      ? (candidate as Document)
      : undefined,
  ) ?? null;

/** Test-only reset for the cached Steam CSS class module. */
export const resetCoverClassModuleCacheForTests = (): void => {
  libraryClassModule = undefined;
};
