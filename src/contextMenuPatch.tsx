/*
 * Decky Metadata - library context-menu integration.
 *
 * Adds a Decky Metadata entry to the per-game context menu in the Steam
 * library, for non-Steam shortcuts.
 *
 * The technique used here to resolve and patch Steam's internal
 * LibraryContextMenu class is derived from the decky-steamgriddb plugin by the
 * SteamGridDB project (https://github.com/SteamGridDB/decky-steamgriddb),
 * which is licensed under the GNU General Public License v3. Because this file
 * is a derivative of that work, Decky Metadata is distributed under the
 * GPL-3.0-or-later license. Full credit to the original authors.
 *
 * Copyright (C) 2026 ZazaMastro
 * Portions copyright (C) the SteamGridDB / decky-steamgriddb contributors.
 *
 * This program is free software: you can redistribute it and/or modify it
 * under the terms of the GNU General Public License as published by the Free
 * Software Foundation, either version 3 of the License, or (at your option)
 * any later version. This program is distributed WITHOUT ANY WARRANTY; see the
 * GNU General Public License for more details.
 */

import {
  afterPatch,
  fakeRenderComponent,
  findInReactTree,
  findInTree,
  findModuleByExport,
  findModuleExport,
  Export,
  MenuItem,
  Navigation,
  Patch,
} from "@decky/ui";
import { isValidElement, type FC, type ReactNode } from "react";

import {
  getNativeOverview,
  isNativeNonSteamShortcut,
  isNativeSteamGame,
  patchInstallStatus,
  hasSteamInternals,
} from "./steam/core";
import { findSteamVar } from "./steam/steamUiModules";
import * as log from "./log";
import { frontendLog } from "./backend";
import { finishedBadgeController } from "./finished/controller";
import { playtimeController } from "./playtime/controller";
import { playtimeGameRoute } from "./playtime/routes";
import { t } from "./i18n";

// The edit key is inserted for shortcuts. Keep the legacy keys in the removal
// set because Steam can reuse menu arrays created by older builds.
const ENTRY_KEY = "decky-metadata-edit";
const FINISHED_KEY = "decky-metadata-finished";
const PLAYTIME_ACTIVITY_KEY = "decky-metadata-playtime-activity";
const REMOVAL_KEYS = new Set([
  ENTRY_KEY,
  FINISHED_KEY,
  PLAYTIME_ACTIVITY_KEY,
  "decky-metadata-hltb",
  "decky-metadata-compatibility",
]);

let contextMenuTraceEnabled = false;
export const setContextMenuTraceEnabled = (enabled: boolean) => {
  contextMenuTraceEnabled = enabled;
};

const hasAppPropertiesHandler = (node: { onSelected?: () => unknown }) =>
  node?.onSelected?.toString?.().includes("AppProperties");

const hasAppPropertiesHelper = (items: any[]): boolean => {
  if (!Array.isArray(items) || items.length === 0) return false;
  return !!findInReactTree(items, hasAppPropertiesHandler);
};

type EntryAnchor = "change-artwork" | "properties" | "end";

const traceMenu = (
  phase: "first-render" | "should-update" | "outer-rerender",
  ownerAppId: number,
  fallbackAppId: number,
  finalAppId: number,
  isAppContextMenu: boolean,
  removedExisting: boolean,
  insertedOrSkipped: string,
  anchor: EntryAnchor | null,
  items: any[]
) => {
  if (!contextMenuTraceEnabled) return;
  try {
    const snippets = (Array.isArray(items) ? items : [])
      .slice(0, 5)
      .map((node: any) => ({
        key: node?.key,
        text: typeof node?.props?.children === "string" ? node.props.children : undefined,
      }));
    frontendLog("trace", "context-menu", {
      phase,
      ownerAppId,
      fallbackAppId,
      finalAppId,
      isAppContextMenu,
      hasAppProperties: isAppContextMenu,
      hasLaunchSource: hasLaunchSourceRow(items),
      removedExisting,
      insertedOrSkipped,
      anchor,
      snippets,
    }).catch(() => undefined);
  } catch (_e) {}
};


/**
 * Resolve Steam's internal LibraryContextMenu class at runtime.
 *
 * First ask Decky's `findVar` for the class itself by its collection,
 * favourite and Manage-submenu methods (the same lookup decky-steamgriddb
 * uses). Without that, find the wrapper component that renders the class and
 * read the type back from a throwaway render. The wrapper is the member that
 * mentions "navigator:" in the webpack module referencing
 * `().LibraryContextMenu`; on Vite/Rolldown SteamUI builds it is found by its
 * `navigator:` + `instance:` forwarding signature. Each step runs when the
 * previous one finds nothing.
 */
const isLibraryContextMenuClass = (value: unknown): boolean => {
  if (typeof value !== "function") return false;
  try {
    const proto = value.prototype;
    return (
      typeof proto?.render === "function" &&
      typeof proto.AddToNewCollection === "function" &&
      typeof proto.AddToFavorites === "function" &&
      typeof proto.BuildManageSubmenu === "function"
    );
  } catch {
    return false;
  }
};

const isViteContextMenuWrapper = (member: unknown): member is FC => {
  if (typeof member !== "function") return false;
  try {
    const source = Function.prototype.toString.call(member);
    return (
      source.length < 220 &&
      source.includes("navigator:") &&
      source.includes("instance:") &&
      source.includes("...")
    );
  } catch {
    return false;
  }
};

export const resolveLibraryContextMenu = (): any => {
  try {
    const menuClass = findSteamVar(isLibraryContextMenuClass);
    if (menuClass) return menuClass;

    const owningModule = findModuleByExport(
      (member: Export) =>
        typeof member?.toString === "function" &&
        member.toString().includes("().LibraryContextMenu")
    );

    const menuComponent = ((owningModule && typeof owningModule === "object"
      ? Object.values(owningModule).find(
          (member) =>
            typeof member?.toString === "function" &&
            member.toString().includes("navigator:")
        )
      : undefined) ??
      (typeof findModuleExport === "function"
        ? findModuleExport((member: Export) => isViteContextMenuWrapper(member))
        : undefined) ??
      findSteamVar(isViteContextMenuWrapper)) as FC | undefined;

    if (typeof menuComponent !== "function") return undefined;
    return fakeRenderComponent(menuComponent)?.type;
  } catch {
    return undefined;
  }
};

export const LibraryContextMenu = resolveLibraryContextMenu();

/**
 * Work out which appid the menu is really for.
 *
 * Steam reuses context-menu instances, so the appid passed in can be stale.
 * Prefer a fresh appid carried on the owning React node; otherwise scan the
 * node tree for an `app.appid` (used by newer Steam clients).
 */
const resolveAppId = (nodes: any[], fallbackAppId: number): number => {
  const fresherNode = (nodes || []).find(
    (node: any) =>
      node?._owner?.pendingProps?.overview?.appid &&
      node._owner.pendingProps.overview.appid !== fallbackAppId
  );
  if (fresherNode) {
    return Number(fresherNode._owner.pendingProps.overview.appid);
  }

  const taggedNode = findInTree(nodes, (node) => node?.app?.appid, {
    walkable: ["props", "children"],
  });
  return Number(taggedNode?.app?.appid ?? fallbackAppId);
};

/** The launch action is present in the library card menu but not the gear menu. */
const hasLaunchSourceRow = (items: unknown[]): boolean => {
  if (!Array.isArray(items) || items.length === 0) return false;
  return !!findInReactTree(
    items,
    (node) => node?.props?.onSelected?.toString?.().includes("launchSource")
  );
};

/** Remove any previously injected entry so re-renders cannot stack copies. */
const removeOurEntry = (items: any[]): boolean => {
  let removed = false;
  for (let index = items.length - 1; index >= 0; index -= 1) {
    if (REMOVAL_KEYS.has(items[index]?.key)) {
      items.splice(index, 1);
      removed = true;
    }
  }
  return removed;
};

const visibleText = (children: ReactNode): string => {
  if (typeof children === "string" || typeof children === "number") return String(children);
  if (Array.isArray(children)) return children.map(visibleText).join("");
  return isValidElement<{ children?: ReactNode }>(children) ? visibleText(children.props.children) : "";
};

const insertOurEntry = (
  items: ({ key?: string | number | null; props?: { children?: ReactNode } } | null | undefined)[],
  appId: number
): EntryAnchor | null => {
  const nativeOverview = getNativeOverview(appId);
  const eligible =
    isNativeNonSteamShortcut(nativeOverview) || isNativeSteamGame(nativeOverview);
  if (!eligible) return null;
  const showFinishedEntry = finishedBadgeController.getSnapshot?.().settings.contextMenu !== false;
  const entries = [];
  if (showFinishedEntry) {
    const finished = finishedBadgeController.isGameFinished(appId);
    const displayName = nativeOverview?.display_name ?? nativeOverview?.localized_name ?? nativeOverview?.name;
    entries.push(
      <MenuItem
        key={FINISHED_KEY}
        onSelected={() => {
          void finishedBadgeController.toggleGameFinished(appId, displayName).catch((error) => {
            log.warn("patch", "context menu finished toggle failed", error);
          });
        }}
      >
        {finished ? t("contextMenu.unmarkFinished") : t("contextMenu.markFinished")}
      </MenuItem>
    );
  }
  entries.push(
    <MenuItem
      key={ENTRY_KEY}
      onSelected={() => Navigation.Navigate(`/decky-metadata/${appId}`)}
    >
      {t("contextMenu.editMetadata")}
    </MenuItem>
  );
  const playtimeSnapshot = playtimeController.getSnapshot?.();
  const showPlaytimeActivityEntry = Boolean(
    playtimeSnapshot?.settingsLoaded
    && playtimeSnapshot.settings?.enabled
    && playtimeSnapshot.settings.contextMenu !== false
    && !playtimeSnapshot.conflict?.pluginName
    && playtimeSnapshot.currentUser,
  );
  if (showPlaytimeActivityEntry) {
    const hasPlaytime = playtimeController.hasRecordedPlaytime?.(appId) ?? false;
    entries.push(
      <MenuItem
        key={PLAYTIME_ACTIVITY_KEY}
        disabled={!hasPlaytime}
        onSelected={hasPlaytime ? () => Navigation.Navigate(playtimeGameRoute(String(appId))) : undefined}
      >
        {t("contextMenu.playtimeActivity")}
      </MenuItem>
    );
  }

  const propertiesIndex = items.findIndex((node) => findInReactTree(node, hasAppPropertiesHandler));
  const artworkIndex = items.findIndex((node, index) => {
    if (propertiesIndex >= 0 && index >= propertiesIndex) return false;
    if (/sgdb|steamgriddb/i.test(String(node?.key))) return true;
    // shortcut: English-only text match, used only when the key check fails
    return visibleText(node?.props?.children) === "Change Artwork...";
  });
  if (artworkIndex >= 0) {
    items.splice(artworkIndex + 1, 0, ...entries);
    return "change-artwork";
  }
  items.splice(propertiesIndex >= 0 ? propertiesIndex : items.length, 0, ...entries);
  return propertiesIndex >= 0 ? "properties" : "end";
};

const syncOurEntry = (
  phase: "first-render" | "should-update" | "outer-rerender",
  items: any[],
  ownerAppId: number,
  fallbackAppId: number
): void => {
  const removed = removeOurEntry(items);
  const isAppContextMenu = hasAppPropertiesHelper(items);

  let inserted: string;
  let finalAppId = 0;
  let anchor: EntryAnchor | null = null;

  if (!isAppContextMenu) {
    inserted = "skipped-incomplete-shape";
  } else if (ownerAppId > 0) {
    finalAppId = ownerAppId;
    inserted = "owner-app-id";
  } else if (fallbackAppId > 0) {
    finalAppId = fallbackAppId;
    inserted = "fallback-app-id";
  } else {
    inserted = "skipped-no-valid-appid";
  }

  if (finalAppId > 0) {
    anchor = insertOurEntry(items, finalAppId);
    if (!anchor) {
      inserted = "skipped-not-eligible";
    }
  }

  traceMenu(
    phase,
    ownerAppId,
    fallbackAppId,
    finalAppId,
    isAppContextMenu,
    removed,
    inserted,
    anchor,
    items
  );
};

/**
 * Patch the library context menu so non-Steam games gain a Decky Metadata entry.
 * @param LibraryContextMenuClass The resolved menu class.
 * @returns An object exposing unpatch() for plugin teardown.
 */
const contextMenuPatch = (LibraryContextMenuClass: any) => {
  if (!LibraryContextMenuClass || !hasSteamInternals()) {
    if (patchInstallStatus.contextMenu === "pending") {
      patchInstallStatus.contextMenu = "skipped-missing-internal";
      log.warn("patch", "context menu patch skipped", { status: patchInstallStatus.contextMenu });
    }
    return { unpatch: () => {} };
  }

  let innerPatch: Patch | undefined;
  let outerPatch: Patch | undefined;
  // Body-prototype patches outlive the menu instance, so unpatch must remove them too.
  const bodyPatches: Patch[] = [];
  const patchedBodies = new Set<object>();

  // Steam reuses a single context-menu instance and installs the inner
  // (body) render patches only once. Those patches must read the appid of
  // whichever game is *currently* opening the menu, not the one captured on
  // first render, so keep the latest values in mutable holders that the outer
  // render refreshes on every open.
  let currentOwnerAppId = 0;
  let currentFallbackAppId = 0;

  // Another plugin's wrapper can keep these patches reachable after unpatch, so they must turn inert.
  let stopped = false;
  const syncEntry = (phase: "first-render" | "should-update" | "outer-rerender", items: any[]) => {
    if (stopped) removeOurEntry(items);
    else syncOurEntry(phase, items, currentOwnerAppId, currentFallbackAppId);
  };

  try {
    outerPatch = afterPatch(
      LibraryContextMenuClass.prototype,
      "render",
    (_renderArgs: any[], menu: any) => {
      currentOwnerAppId = Number(
        menu?._owner?.pendingProps?.overview?.appid ?? 0
      );
      currentFallbackAppId = resolveAppId(menu?.props?.children ?? [], 0);

      if (!innerPatch && !stopped) {
        innerPatch = afterPatch(menu, "type", (_typeArgs: any[], rendered: any) => {
          const bodyPrototype = rendered?.type?.prototype;
          if (stopped || !bodyPrototype || patchedBodies.has(bodyPrototype)) return rendered;
          patchedBodies.add(bodyPrototype);
          // First render of the menu body.
          bodyPatches.push(afterPatch(
            bodyPrototype,
            "render",
            (_args: any[], output: any) => {
              const items = output?.props?.children?.[0];
              try {
                syncEntry("first-render", items);
              } catch (_error) {
                // Steam reshapes this tree often; skip on mismatch.
              }
              return output;
            }
          ));

          // Subsequent updates when Steam refreshes the app overview.
          bodyPatches.push(afterPatch(
            bodyPrototype,
            "shouldComponentUpdate",
            ([nextProps]: any[], shouldUpdate: boolean) => {
              try {
                if (shouldUpdate === true) {
                  syncEntry("should-update", nextProps.children);
                } else {
                  removeOurEntry(nextProps.children);
                }
              } catch (_error) {
                // Not our menu; leave the decision untouched.
              }
              return shouldUpdate;
            }
          ));

          return rendered;
        });
      } else if (Array.isArray(menu?.props?.children)) {
        try {
          syncEntry("outer-rerender", menu.props.children);
        } catch (_error) {
          // Ignore non-matching menus.
        }
      }

      return menu;
    }
  );
  patchInstallStatus.contextMenu = "installed";
  log.info("patch", "context menu patch installed", { status: patchInstallStatus.contextMenu });
  } catch (error) {
    patchInstallStatus.contextMenu = "failed";
    log.warn("patch", "context menu patch failed", { status: patchInstallStatus.contextMenu }, error);
  }

  return {
    unpatch: () => {
      stopped = true;
      for (const patch of [...bodyPatches.splice(0).reverse(), outerPatch, innerPatch]) {
        try {
          patch?.unpatch();
        } catch (error) {
          log.warn("patch", "context menu unpatch failed", error);
        }
      }
    },
  };
};

export default contextMenuPatch;
