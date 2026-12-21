import { describe, expect, it, vi } from "vitest";
import type { PlaytimeSyncPeer, PlaytimeSyncStatus } from "../api";

vi.mock("@decky/ui", () => ({
  DropdownItem: "DropdownItem",
  Field: "Field",
}));
vi.mock("../../i18n", () => ({
  formatDateTime: (value: Date) => value.toISOString(),
  useT: () => (key: string, options?: Record<string, string>) =>
    options && Object.keys(options).length > 0 ? `${key}:${Object.values(options).join(" ")}` : key,
}));
vi.mock("../../styles", () => ({ inlineStatusStyle: (status: string) => ({ status }) }));

import { DeviceFreshnessList } from "./DeviceFreshnessList";

type Node = { type?: unknown; props?: Record<string, any> & { children?: unknown } };
const nodes = (value: unknown): Node[] => {
  if (value == null || typeof value !== "object") return [];
  if (Array.isArray(value)) return value.flatMap(nodes);
  const element = value as Node;
  const childTree = typeof element.type === "function"
    ? (element.type as (props: Record<string, unknown>) => unknown)(element.props ?? {})
    : element.props?.children;
  return [element, ...nodes(childTree)];
};
const syncStatus = (overrides: Partial<PlaytimeSyncStatus> = {}): PlaytimeSyncStatus => ({
  device_id: "local",
  device_name: null,
  default_device_name: "",
  mode: "folder",
  folder: { folder_id: "folder", path: "/sync", default_path: "/sync", exists: true, peer_file_count: 0 },
  r2: { configured: false, bucket: null, endpoint_host: null },
  peers: [],
  last_publish_at: null,
  last_sync_at: null,
  last_error: null,
  ...overrides,
});
const peer = (device_id: string, imported_at: number, device_name: string | null = null): PlaytimeSyncStatus["peers"][number] => ({
  device_id,
  imported_at,
  mtime: imported_at * 1_000_000,
  device_name,
});
const statusOf = (tree: unknown, label: string) => {
  const field = nodes(tree).find((node) => node.type === "Field" && node.props?.label === label);
  const status = nodes(field).find((node) => node.type === "div" && node.props?.style?.status);
  return { field, status: status?.props?.style?.status, text: status?.props?.children };
};

describe("DeviceFreshnessList", () => {
  it("reports failed peers as failed and keeps idle previously-synced peers healthy instead of stale", () => {
    const now = Date.now() / 1000;
    const peerStatuses: PlaytimeSyncPeer[] = [
      { device_id: "device-failed", rows: 0, status: "invalid", error: "bad snapshot", device_name: null },
    ];
    const tree = DeviceFreshnessList({
      status: syncStatus({
        peers: [
          peer("device-failed", now - 60),
          peer("device-idle", now - 5 * 86_400),
        ],
        last_sync_at: now - 30,
      }),
      peerStatuses,
      scope: "all",
      onScopeChange: vi.fn(),
    });

    expect(nodes(tree).some((node) => node.props?.children === "playtimeSetup.deviceHint")).toBe(false);
    expect(statusOf(tree, "playtimeSetup.thisDevice")).toMatchObject({
      status: "success",
      text: "playtimeSetup.freshnessSynced",
    });
    expect(statusOf(tree, "playtimeSetup.thisDevice").field?.props?.description)
      .toMatch(/^playtimeSetup\.lastSynced:/);
    expect(statusOf(tree, "device-failed")).toMatchObject({
      status: "error",
      text: "playtimeSetup.freshnessFailed",
    });
    expect(statusOf(tree, "device-idle")).toMatchObject({
      status: "success",
      text: "playtimeSetup.freshnessSynced",
    });
  });

  it("lists a failed peer that status.peers omits exactly once", () => {
    const tree = DeviceFreshnessList({
      status: syncStatus({ mode: "r2", peers: [], last_sync_at: null }),
      peerStatuses: [{ device_id: "device-remote", rows: 0, status: "error", error: "unreadable", device_name: null }],
      scope: "all",
      onScopeChange: vi.fn(),
    });
    const remote = statusOf(tree, "device-remote");

    expect(nodes(tree).filter((node) => node.type === "Field" && node.props?.label === "device-remote")).toHaveLength(1);
    expect(remote).toMatchObject({ status: "error", text: "playtimeSetup.freshnessFailed" });
  });

  it("shows the local and peer names when published", () => {
    const now = Date.now() / 1000;
    const tree = DeviceFreshnessList({
      status: syncStatus({
        device_id: "local",
        device_name: "Living Room",
        default_device_name: "deck-local",
        peers: [peer("device-bedroom", now - 10, "Bedroom Deck")],
        last_sync_at: now - 5,
      }),
      scope: "all",
      onScopeChange: vi.fn(),
    });

    expect(statusOf(tree, "playtimeScreens.thisDeviceNamed:Living Room")).toMatchObject({
      status: "success",
      text: "playtimeSetup.freshnessSynced",
    });
    expect(statusOf(tree, "Bedroom Deck")).toMatchObject({
      status: "success",
      text: "playtimeSetup.freshnessSynced",
    });
  });

  it("marks a local device with a sync error as failed and a never synced device as never", () => {
    const failed = DeviceFreshnessList({
      status: syncStatus({ last_sync_at: null, last_error: "publish failed" }),
      scope: "all",
      onScopeChange: vi.fn(),
    });
    const failedLocal = statusOf(failed, "playtimeSetup.thisDevice");

    expect(failedLocal).toMatchObject({ status: "error", text: "playtimeSetup.freshnessFailed" });
    expect(failedLocal.field?.props?.description).toBeUndefined();

    const never = DeviceFreshnessList({
      status: syncStatus({ last_sync_at: null, last_error: null }),
      scope: "all",
      onScopeChange: vi.fn(),
    });
    const neverLocal = statusOf(never, "playtimeSetup.thisDevice");

    expect(neverLocal).toMatchObject({ status: "idle", text: "playtimeSetup.neverSynced" });
    expect(neverLocal.field?.props?.description).toBeUndefined();
  });
});
