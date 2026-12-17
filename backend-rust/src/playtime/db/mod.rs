mod associations;
pub(crate) mod identity;
mod migrations;
mod rpc;
mod state;
mod stats;

pub use migrations::migrate;
pub(crate) use state::EDIT_GROUP_PREFIX_LEN;
pub use state::{DbState, db_path};

pub const METHODS: &[&str] = &[
    "playtime_set_current_user",
    "playtime_clear_current_user",
    "playtime_get_current_user",
    "playtime_add_time",
    "playtime_apply_manual_time_correction",
    "playtime_delete_session",
    "playtime_update_session",
    "playtime_delete_game",
    "playtime_cleanup_short_sessions",
    "playtime_get_games_dictionary",
    "playtime_get_all_tracking_configs",
    "playtime_set_game_tracking_status",
    "playtime_remove_game_tracking_status",
    "playtime_get_game_tracking_status",
    "playtime_daily_statistics_for_period",
    "playtime_statistics_for_last_two_weeks",
    "playtime_fetch_playtime_information",
    "playtime_all_time_summary",
    "playtime_per_game_overall_statistics",
    "playtime_tracking_game_totals",
    "playtime_game_sessions",
    "playtime_get_association_candidates",
    "playtime_create_game_association",
    "playtime_get_game_association_component",
    "playtime_confirm_game_association_component",
    "playtime_detach_game_association_member",
    "playtime_dissolve_game_association_component",
    "playtime_get_all_game_associations",
    "playtime_resolve_covers",
    "playtime_get_finished_games",
];

pub async fn dispatch(
    state: std::sync::Arc<crate::state::AppState>,
    method: &str,
    args: Vec<serde_json::Value>,
) -> decky_plugin::MethodResult {
    rpc::dispatch(state, method, args).await
}
