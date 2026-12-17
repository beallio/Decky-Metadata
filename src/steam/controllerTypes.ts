import { t } from "../i18n";
import type {
  SteamControllerRecord,
  SteamControllerStoreBoundary,
  SteamInternals,
} from "../types";

export const STEAM_DECK_CONTROLLER_TYPE = 4;
export const LEGION_GO_S_CONTROLLER_TYPE = 102;
export const AFFLICTED_CONTROLLER_TYPES = new Set<number>([
  LEGION_GO_S_CONTROLLER_TYPE,
]);

type ControllerStoreSource = SteamControllerStoreBoundary | null;
type ControllerInternals = Pick<
  SteamInternals,
  "ControllerStore" | "controllerStore"
>;
type SteamUIControllerBoundary = {
  MostRecentlyActiveController?: unknown;
  ActiveControllerIndex?: unknown;
  MostRecentlyActiveControllerIndex?: unknown;
};
export type ActiveControllerInternals = ControllerInternals & {
  SteamUIStore?: SteamUIControllerBoundary;
};
export type ActiveControllerInfo = {
  nControllerType: number;
  nControllerStyle?: number;
};

const validControllerIndex = (value: unknown): value is number =>
  typeof value === "number" && Number.isInteger(value) && value >= 0;

const validControllerType = (value: unknown): value is number =>
  typeof value === "number" && Number.isInteger(value) && value >= 0;

const readControllerStore = (internals?: ControllerInternals | null): ControllerStoreSource => {
  try {
    const boundary = internals ?? (globalThis as unknown as ControllerInternals);
    const upper = boundary.ControllerStore;
    if (upper && typeof upper.GetControllers === "function") return upper;
    const lower = boundary.controllerStore;
    if (lower && typeof lower.GetControllers === "function") return lower;
    return null;
  } catch (_error) {
    return null;
  }
};

const extractControllers = (store?: ControllerStoreSource): readonly unknown[] | null => {
  try {
    if (!store) return null;
    const getControllers = store.GetControllers;
    if (typeof getControllers !== "function") return null;
    const value = getControllers.call(store);
    return Array.isArray(value) ? value : null;
  } catch (_error) {
    return null;
  }
};

const extractControllerType = (record: unknown): number | null => {
  try {
    if (record === null || typeof record !== "object") return null;
    const value = (record as SteamControllerRecord).eControllerType;
    return validControllerType(value) ? value : null;
  } catch (_error) {
    return null;
  }
};

const extractControllerIndex = (record: unknown): number | null => {
  try {
    if (record === null || typeof record !== "object") return null;
    const value = (record as SteamControllerRecord).nControllerIndex;
    return validControllerIndex(value) ? value : null;
  } catch (_error) {
    return null;
  }
};

const extractControllerStyle = (record: unknown): number | undefined => {
  try {
    if (record === null || typeof record !== "object") return undefined;
    const value = (record as SteamControllerRecord).eControllerStyle;
    return validControllerType(value) ? value : undefined;
  } catch (_error) {
    return undefined;
  }
};

const extractControllerInfo = (record: unknown): ActiveControllerInfo | null => {
  const nControllerType = extractControllerType(record);
  if (nControllerType === null) return null;
  const nControllerStyle = extractControllerStyle(record);
  return nControllerStyle === undefined ? { nControllerType } : { nControllerType, nControllerStyle };
};

const readSteamUIStore = (internals?: ActiveControllerInternals | null): SteamUIControllerBoundary | null => {
  try {
    const boundary = internals ?? (globalThis as unknown as ActiveControllerInternals);
    const store = boundary.SteamUIStore;
    return store && typeof store === "object" ? store : null;
  } catch (_error) {
    return null;
  }
};

const readActiveControllerIndex = (store: SteamUIControllerBoundary | null): number | null => {
  if (!store) return null;
  try {
    if (validControllerIndex(store.ActiveControllerIndex)) return store.ActiveControllerIndex;
  } catch (_error) {
    // Ignore restricted ActiveControllerIndex getter.
  }
  try {
    if (validControllerIndex(store.MostRecentlyActiveControllerIndex)) return store.MostRecentlyActiveControllerIndex;
  } catch (_error) {
    // Ignore restricted MostRecentlyActiveControllerIndex getter.
  }
  return null;
};

export const getActiveControllerInfo = (
  internals?: ActiveControllerInternals | null,
): ActiveControllerInfo | null => {
  try {
    const uiStore = readSteamUIStore(internals);
    if (uiStore) {
      try {
        const recent = extractControllerInfo(uiStore.MostRecentlyActiveController);
        if (recent) return recent;
      } catch (_error) {
        // Fall through to ControllerStore lookup.
      }
    }
    const controllers = extractControllers(readControllerStore(internals));
    if (!controllers || controllers.length === 0) return null;
    const activeIndex = readActiveControllerIndex(uiStore);
    if (activeIndex !== null) {
      for (const record of controllers) {
        if (extractControllerIndex(record) !== activeIndex) continue;
        const info = extractControllerInfo(record);
        if (info) return info;
      }
    }
    for (const record of controllers) {
      const info = extractControllerInfo(record);
      if (info) return info;
    }
    return null;
  } catch (_error) {
    return null;
  }
};

const readControllerTypeAtIndex = (controllerIndex: number, rawControllers: readonly unknown[]): number | null => {
  for (const record of rawControllers) {
    const index = extractControllerIndex(record);
    if (index === null || index !== controllerIndex) continue;
    return extractControllerType(record);
  }
  return null;
};

export const controllerTypeForIndex = (
  controllerIndex: unknown,
  internals?: ControllerInternals | null,
): number | null => {
  try {
    if (!validControllerIndex(controllerIndex)) return null;
    const controllers = extractControllers(readControllerStore(internals));
    if (!controllers) return null;
    return readControllerTypeAtIndex(controllerIndex, controllers);
  } catch (_error) {
    return null;
  }
};

export const getConnectedControllerTypes = (
  internals?: ControllerInternals | null,
): number[] => {
  try {
    const controllers = extractControllers(readControllerStore(internals));
    if (!controllers) return [];
    const values = new Set<number>();
    for (const record of controllers) {
      const type = extractControllerType(record);
      if (type === null) continue;
      values.add(type);
    }
    return Array.from(values).sort((left, right) => left - right);
  } catch (_error) {
    return [];
  }
};

export const sourceFilterForControllerType = (
  controllerType: number | null,
  requestedFilter: boolean,
): boolean => {
  if (!requestedFilter) return false;
  if (controllerType === null) return requestedFilter;
  return !AFFLICTED_CONTROLLER_TYPES.has(controllerType) && requestedFilter;
};

const KNOWN_CONTROLLER_TYPES = new Map<number, string>([
  [STEAM_DECK_CONTROLLER_TYPE, "Steam Deck"],
  [LEGION_GO_S_CONTROLLER_TYPE, "Legion Go S"],
]);

export const formatConnectedControllerTypes = (
  types: readonly number[] | undefined | null,
): string => {
  if (!Array.isArray(types)) return t("common.unknown");
  const sorted = Array.from(new Set(types.filter(validControllerType)))
    .sort((left, right) => left - right);
  if (sorted.length === 0) return t("common.unknown");
  const labels: string[] = [];
  for (const type of sorted) {
    const label = KNOWN_CONTROLLER_TYPES.get(type);
    labels.push(label === undefined ? t("controllerTypes.type", { type }) : `${label} (${type})`);
  }
  return labels.join(", ");
};
