import { openFilePicker, type FilePickerRes, type FileSelectionType } from "@decky/api";

// FileSelectionType is a const enum in @decky/api (0 = FILE, 1 = FOLDER).
// Numeric literals avoid isolatedModules/rollup const-enum issues while staying typed.
export const FILE_SELECTION_FILE = 0 as FileSelectionType;
export const FILE_SELECTION_FOLDER = 1 as FileSelectionType;

export const DEFAULT_DOWNLOADS_PATH = "/home/deck/Downloads";
export const DEFAULT_HOME_PATH = "/home/deck";

// Older Decky Loaders ignore the trailing AbortSignal; newer Loaders cancel on abort.
type CancellableFilePicker = (
  ...args: [...Parameters<typeof openFilePicker>, signal?: AbortSignal]
) => Promise<FilePickerRes | string | null | undefined>;

type DeckyLoaderGlobal = typeof globalThis & {
  DeckyPluginLoader?: { openFilePicker?: typeof openFilePicker };
};

export class FilePickerUnavailableError extends Error {
  constructor() {
    super("Decky file picker is unavailable");
    this.name = "FilePickerUnavailableError";
  }
}

export type PickLocalFileOptions = {
  startPath?: string;
  extensions?: string[];
  showHiddenFiles?: boolean;
  allowAllFiles?: boolean;
  signal?: AbortSignal;
};

export type PickLocalFolderOptions = {
  startPath?: string;
  showHiddenFiles?: boolean;
  signal?: AbortSignal;
};

function resolveFilePicker(): CancellableFilePicker | undefined {
  if (typeof openFilePicker === "function") {
    return openFilePicker as CancellableFilePicker;
  }
  const fallback = (globalThis as DeckyLoaderGlobal).DeckyPluginLoader?.openFilePicker;
  return typeof fallback === "function" ? (fallback as CancellableFilePicker) : undefined;
}

function extractSelectedPath(selected: FilePickerRes | string | null | undefined): string | null {
  if (!selected) return null;
  const path = typeof selected === "string" ? selected : selected.realpath || selected.path;
  return typeof path === "string" && path.length > 0 ? path : null;
}

export function isFilePickerCancelError(error: unknown): boolean {
  if (!error) return true;
  if (typeof error === "object" && "name" in error && (error as { name?: unknown }).name === "AbortError") {
    return true;
  }
  const message = error instanceof Error ? error.message : String(error);
  return !message || /cancel|abort/i.test(message);
}

/**
 * Opens Decky Loader's native SteamOS file picker modal for selecting a file.
 * Always passes `includeFolders = true` so subdirectories remain visible and navigable.
 * Returns `null` when the user cancels or the abort signal fires.
 */
export async function pickLocalFile(options: PickLocalFileOptions = {}): Promise<string | null> {
  const picker = resolveFilePicker();
  if (!picker) throw new FilePickerUnavailableError();
  const {
    startPath = DEFAULT_DOWNLOADS_PATH,
    extensions,
    showHiddenFiles,
    allowAllFiles,
    signal,
  } = options;
  try {
    const selected = await picker(
      FILE_SELECTION_FILE,
      startPath,
      true,
      true,
      undefined,
      extensions,
      showHiddenFiles,
      allowAllFiles,
      undefined,
      signal,
    );
    if (signal?.aborted) return null;
    return extractSelectedPath(selected);
  } catch (error) {
    if (signal?.aborted || isFilePickerCancelError(error)) return null;
    throw error;
  }
}

/**
 * Opens Decky Loader's native SteamOS file picker modal for selecting a directory.
 * Returns `null` when the user cancels or the abort signal fires.
 */
export async function pickLocalFolder(options: PickLocalFolderOptions = {}): Promise<string | null> {
  const picker = resolveFilePicker();
  if (!picker) throw new FilePickerUnavailableError();
  const {
    startPath = DEFAULT_HOME_PATH,
    showHiddenFiles,
    signal,
  } = options;
  try {
    const selected = await picker(
      FILE_SELECTION_FOLDER,
      startPath,
      false,
      true,
      undefined,
      undefined,
      showHiddenFiles,
      undefined,
      undefined,
      signal,
    );
    if (signal?.aborted) return null;
    return extractSelectedPath(selected);
  } catch (error) {
    if (signal?.aborted || isFilePickerCancelError(error)) return null;
    throw error;
  }
}
