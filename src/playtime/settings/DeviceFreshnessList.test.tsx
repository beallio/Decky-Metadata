import { describe, expect, it, vi } from "vitest";
import type { PlaytimeSyncPeer, PlaytimeSyncStatus } from "../api";

vi.mock("@decky/ui", () => ({
  DropdownItem: "DropdownItem",
  Field: "Field",
}));
vi.mock("../../i18n", () => ({
  formatDateTime: (value: Date) => value.toISOString(),
  useT: () => (key: string, options?: { value?: string }) => options?.value ? `${key}:${options.value}` : key,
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
  mode: "syncthing",
  syncthing: { detected: true, folder_id: "folder", path: "/sync", device_ids: [] },
  r2: { configured: false, bucket: null, endpoint_host: null },
  peers: [],
  last_publish_at: null,
  last_sync_at: null,
  last_error: null,
  ...overrides,
});
const peer = (device_id: string, imported_at: number): PlaytimeSyncStatus["peers"][number] => ({
  device_id,
  imported_at,
  mtime: imported_at * 1_000_000,
});
const statusOf = (tree: unknown, label: string) => {
  const field = nodes(tree).find((node) => node.type === "Field" && node.props?.label === label);
  const status = nodes(field).find((node) => node.type === "div" && node.props?.style?.status);
  return { field, status: status?.props?.style?.status, text: status?.props?.children };
};

describe("DeviceFreshnessList", () => {
  it("reports a recently synced failed peer as failed while an old successful peer is stale", () => {
    const now = Date.now() / 1000;
    const peerStatuses: PlaytimeSyncPeer[] = [
      { device_id: "device-failed", rows: 0, status: "invalid", error: "bad snapshot" },
    ];
    const tree = DeviceFreshnessList({
      status: syncStatus({
        peers: [
          peer("device-failed", now - 60),
          peer("device-stale", now - 2 * 86_400),
        ],
        last_sync_at: now - 30,
      }),
      peerStatuses,
      scope: "all",
      onScopeChange: vi.fn(),
    });

    expect(nodes(tree).some((node) => node.props?.children === "playtimeSetup.deviceHint")).toBe(true);
    expect(statusOf(tree, "playtimeSetup.thisDevice")).toMatchObject({
      status: "success",
      text: "playtimeSetup.freshnessCurrent",
    });
    expect(statusOf(tree, "playtimeSetup.thisDevice").field?.props?.description)
      .toMatch(/^playtimeSetup\.lastSynced:/);
    expect(statusOf(tree, "device-failed")).toMatchObject({
      status: "error",
      text: "playtimeSetup.freshnessFailed",
    });
    expect(statusOf(tree, "device-stale")).toMatchObject({
      status: "warning",
      text: "playtimeSetup.freshnessStale",
    });
  });

  it("lists a failed peer that status.peers omits exactly once", () => {
    const tree = DeviceFreshnessList({
      status: syncStatus({ mode: "r2", peers: [], last_sync_at: null }),
      peerStatuses: [{ device_id: "device-remote", rows: 0, status: "error", error: "unreadable" }],
      scope: "all",
      onScopeChange: vi.fn(),
    });
    const remote = statusOf(tree, "device-remote");

    expect(nodes(tree).filter((node) => node.type === "Field" && node.props?.label === "device-remote")).toHaveLength(1);
    expect(remote).toMatchObject({ status: "error", text: "playtimeSetup.freshnessFailed" });
  });

  it("marks a local device with a sync error as failed and a never synced device as never, not out of date", () => {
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
    expect(nodes(never).some((node) => node.props?.children === "playtimeSetup.freshnessStale")).toBe(false);
  });
});
