import { beforeEach, describe, expect, it, vi } from "vitest";

const openFilePickerMock = vi.hoisted(() => vi.fn());

vi.mock("@decky/api", () => ({
  openFilePicker: openFilePickerMock,
}));

import {
  DEFAULT_DOWNLOADS_PATH,
  DEFAULT_HOME_PATH,
  FILE_SELECTION_FILE,
  FILE_SELECTION_FOLDER,
  pickLocalFile,
  pickLocalFolder,
} from "./deckyFilePicker";

describe("deckyFilePicker", () => {
  beforeEach(() => {
    openFilePickerMock.mockReset();
  });

  it("includes folders when picking a file so subdirectories are navigable", async () => {
    openFilePickerMock.mockResolvedValueOnce({
      path: "/home/deck/Downloads/sub/r2.json",
      realpath: "/home/deck/Downloads/sub/r2.json",
    });
    const controller = new AbortController();

    const result = await pickLocalFile({
      startPath: DEFAULT_DOWNLOADS_PATH,
      extensions: ["json"],
      signal: controller.signal,
    });

    expect(result).toBe("/home/deck/Downloads/sub/r2.json");
    expect(openFilePickerMock).toHaveBeenCalledWith(
      FILE_SELECTION_FILE,
      "/home/deck/Downloads",
      true,
      true,
      undefined,
      ["json"],
      undefined,
      undefined,
      undefined,
      controller.signal,
    );
  });

  it("opens folder selection with includeFiles=false and includeFolders=true", async () => {
    openFilePickerMock.mockResolvedValueOnce({
      path: "/run/media/mmcblk0p1/Backups",
      realpath: "/run/media/mmcblk0p1/Backups",
    });

    const result = await pickLocalFolder({ startPath: DEFAULT_HOME_PATH });

    expect(result).toBe("/run/media/mmcblk0p1/Backups");
    expect(openFilePickerMock).toHaveBeenCalledWith(
      FILE_SELECTION_FOLDER,
      "/home/deck",
      false,
      true,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
    );
  });

  it("returns null on user cancellation or abort", async () => {
    openFilePickerMock.mockRejectedValueOnce("User canceled");
    expect(await pickLocalFile()).toBeNull();

    const controller = new AbortController();
    openFilePickerMock.mockImplementationOnce(async () => {
      controller.abort();
      return { path: "/home/deck/Downloads/r2.json", realpath: "/home/deck/Downloads/r2.json" };
    });
    expect(await pickLocalFile({ signal: controller.signal })).toBeNull();
  });

  it("rethrows unexpected picker errors", async () => {
    openFilePickerMock.mockRejectedValueOnce(new Error("permission denied"));
    await expect(pickLocalFile()).rejects.toThrow("permission denied");
  });
});
