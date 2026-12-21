import { describe, expect, it } from "vitest";
import type { PlaytimeSyncStatus } from "./api";
import { deviceDisplayName } from "./deviceNames";

const t = (key: string, options?: Record<string, unknown>) =>
  options?.name ? `${key}:${String(options.name)}` : key;

const status = (overrides: Partial<PlaytimeSyncStatus> = {}): PlaytimeSyncStatus => ({
  device_id: "local",
  device_name: null,
  default_device_name: "deck-local",
  mode: "folder",
  folder: { folder_id: "folder", path: "/sync", default_path: "/sync", exists: true, peer_file_count: 0 },
  r2: { configured: false, bucket: null, endpoint_host: null },
  peers: [],
  last_publish_at: null,
  last_sync_at: null,
  last_error: null,
  ...overrides,
});

describe("deviceDisplayName", () => {
  it("labels a named local device and falls back to the regular label when unnamed", () => {
    expect(deviceDisplayName(
      status({ device_name: "Living Room" }),
      "local",
      "local",
      t,
      "This device",
    )).toBe("playtimeScreens.thisDeviceNamed:Living Room");

    expect(deviceDisplayName(
      status({ device_name: null, default_device_name: "deck-local" }),
      "local",
      "local",
      t,
      "This device",
    )).toBe("playtimeScreens.thisDeviceNamed:deck-local");

    expect(deviceDisplayName(
      status({ device_name: null, default_device_name: "" }),
      "local",
      "local",
      t,
      "This device",
    )).toBe("This device");
  });

  it("labels a named peer and falls back for an unnamed peer", () => {
    const withPeers = status({
      peers: [
        { device_id: "remote-named", imported_at: 1, mtime: 1, device_name: "Bedroom Deck" },
        { device_id: "remote-unnamed", imported_at: 1, mtime: 1, device_name: null },
        { device_id: "remote-blank", imported_at: 1, mtime: 1, device_name: "   " },
      ],
    });

    expect(deviceDisplayName(withPeers, "remote-named", "local", t, "Other device")).toBe("Bedroom Deck");
    expect(deviceDisplayName(withPeers, "remote-unnamed", "local", t, "Other device")).toBe("Other device");
    expect(deviceDisplayName(withPeers, "remote-blank", "local", t, "Other device 2")).toBe("Other device 2");
    expect(deviceDisplayName(withPeers, "missing", "local", t, "short-id")).toBe("short-id");
    expect(deviceDisplayName(withPeers, "", "local", t, "Other device")).toBe("");
  });
});
