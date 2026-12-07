mod associations;
mod identity;
mod migrations;
mod rpc;
mod state;
mod stats;

pub use migrations::migrate;
pub use state::{db_path, DbState};

pub const METHODS: &[&str] = &[
    "playtime_set_current_user",
    "playtime_clear_current_user",
    "playtime_get_current_user",
    "playtime_add_time",
    "playtime_apply_manual_time_correction",
    "playtime_get_game",
    "playtime_get_games_dictionary",
    "playtime_has_data_before_batch",
    "playtime_get_all_tracking_configs",
    "playtime_set_game_tracking_status",
    "playtime_remove_game_tracking_status",
    "playtime_get_game_tracking_status",
    "playtime_save_game_checksum",
    "playtime_save_game_checksum_bulk",
    "playtime_remove_game_checksum",
    "playtime_remove_all_game_checksum",
    "playtime_remove_all_checksums",
    "playtime_get_games_checksum",
    "playtime_link_game_to_game_with_checksum",
    "playtime_daily_statistics_for_period",
    "playtime_statistics_for_last_two_weeks",
    "playtime_fetch_playtime_information",
    "playtime_per_game_overall_statistics",
    "playtime_short_per_game_overall_statistics",
    "playtime_game_sessions",
    "playtime_get_association_candidates",
    "playtime_create_game_association",
    "playtime_get_game_association_component",
    "playtime_confirm_game_association_component",
    "playtime_detach_game_association_member",
    "playtime_dissolve_game_association_component",
    "playtime_remove_game_association",
    "playtime_get_all_game_associations",
    "playtime_get_game_association",
    "playtime_can_game_be_parent",
    "playtime_can_game_be_child",
];

pub async fn dispatch(
    state: std::sync::Arc<crate::state::AppState>,
    method: &str,
    args: Vec<serde_json::Value>,
) -> decky_plugin::MethodResult {
    rpc::dispatch(state, method, args).await
}
