import { describe, expect, it, vi } from "vitest";

const methods = vi.hoisted(() => [] as string[]);
vi.mock("@decky/api", () => ({
  callable: (method: string) => {
    methods.push(method);
    return async (...args: unknown[]) => ({ method, args });
  },
}));

import { addTime, setCurrentUser } from "./api";

describe("PlayTime RPC bindings", () => {
  it("binds every backend PlayTime method", () => {
    expect(methods).toEqual([
      "playtime_set_current_user", "playtime_clear_current_user", "playtime_get_current_user", "playtime_add_time",
      "playtime_apply_manual_time_correction", "playtime_get_game", "playtime_get_games_dictionary",
      "playtime_has_data_before_batch", "playtime_get_all_tracking_configs", "playtime_set_game_tracking_status",
      "playtime_remove_game_tracking_status", "playtime_get_game_tracking_status", "playtime_save_game_checksum",
      "playtime_save_game_checksum_bulk", "playtime_remove_game_checksum", "playtime_remove_all_game_checksum",
      "playtime_remove_all_checksums", "playtime_get_games_checksum", "playtime_link_game_to_game_with_checksum",
      "playtime_daily_statistics_for_period", "playtime_statistics_for_last_two_weeks", "playtime_fetch_playtime_information",
      "playtime_per_game_overall_statistics", "playtime_short_per_game_overall_statistics", "playtime_game_sessions",
      "playtime_get_association_candidates", "playtime_create_game_association", "playtime_get_game_association_component",
      "playtime_confirm_game_association_component", "playtime_detach_game_association_member",
      "playtime_dissolve_game_association_component", "playtime_remove_game_association", "playtime_get_all_game_associations",
      "playtime_get_game_association", "playtime_can_game_be_parent", "playtime_can_game_be_child",
      "playtime_import_scan", "playtime_import_run", "playtime_get_game_checksum", "playtime_resolve_game_payloads",
      "playtime_is_flatpak_app_installed", "playtime_get_shortcut_app_details", "playtime_sync_status",
      "playtime_sync_syncthing_detect", "playtime_sync_syncthing_setup", "playtime_sync_r2_import_config",
      "playtime_sync_r2_test", "playtime_sync_disconnect", "playtime_sync_now",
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
  });
});
