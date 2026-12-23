import { describe, expect, it, vi } from "vitest";

const methods = vi.hoisted(() => [] as string[]);
vi.mock("@decky/api", () => ({
  callable: (method: string) => {
    methods.push(method);
    return async (...args: unknown[]) => ({ method, args });
  },
}));

import { addTime, cleanupShortSessions, detachGameAssociationMember, dissolveGameAssociationComponent, getGameAssociationComponent, setCurrentUser, setSyncDeviceName } from "./api";

describe("PlayTime RPC bindings", () => {
  it("binds every backend PlayTime method", () => {
    expect(methods).toEqual([
      "playtime_set_current_user", "playtime_clear_current_user", "playtime_get_current_user", "playtime_add_time",
      "playtime_apply_manual_time_correction", "playtime_delete_session", "playtime_update_session", "playtime_delete_game",
      "playtime_cleanup_short_sessions",
      "playtime_get_games_dictionary", "playtime_get_all_tracking_configs",
      "playtime_set_game_tracking_status", "playtime_remove_game_tracking_status", "playtime_get_game_tracking_status",
      "playtime_daily_statistics_for_period", "playtime_statistics_for_last_two_weeks", "playtime_fetch_playtime_information",
      "playtime_per_game_overall_statistics", "playtime_tracking_game_totals", "playtime_game_sessions", "playtime_all_time_summary", "playtime_get_association_candidates",
      "playtime_create_game_association", "playtime_get_game_association_component", "playtime_confirm_game_association_component",
      "playtime_detach_game_association_member", "playtime_dissolve_game_association_component", "playtime_get_all_game_associations",
      "playtime_resolve_covers",
      "playtime_import_scan", "playtime_import_run", "playtime_sync_status", "playtime_sync_set_device_name", "playtime_sync_folder_setup",
      "playtime_sync_r2_import_config", "playtime_sync_r2_test",
      "playtime_sync_disconnect", "playtime_sync_now",
      "playtime_backup_export", "playtime_backup_inspect", "playtime_backup_restore",
    ]);
  });

  it("preserves arguments passed to the typed callables", async () => {
    expect(await setCurrentUser("76561198000000001")).toEqual({
      method: "playtime_set_current_user",
      args: ["76561198000000001"],
    });
    const request = {
      steam_user_id: "76561198000000001",
      started_at: 10,
      ended_at: 20,
      game_id: "440",
      game_name: "Team Fortress 2",
      tz_offset_min: -420,
    };
    expect(await addTime(request)).toEqual({ method: "playtime_add_time", args: [request] });
    expect(await cleanupShortSessions(null, null)).toEqual({
      method: "playtime_cleanup_short_sessions",
      args: [null, null],
    });
    expect(await cleanupShortSessions("440", "preview-token")).toEqual({
      method: "playtime_cleanup_short_sessions",
      args: ["440", "preview-token"],
    });
    expect(await getGameAssociationComponent("42")).toEqual({ method: "playtime_get_game_association_component", args: ["42"] });
    expect(await detachGameAssociationMember("42")).toEqual({ method: "playtime_detach_game_association_member", args: ["42"] });
    expect(await dissolveGameAssociationComponent("42")).toEqual({ method: "playtime_dissolve_game_association_component", args: ["42"] });
    expect(await setSyncDeviceName("Living Room Deck")).toEqual({ method: "playtime_sync_set_device_name", args: ["Living Room Deck"] });
    expect(await setSyncDeviceName(null)).toEqual({ method: "playtime_sync_set_device_name", args: [null] });
  });
});
