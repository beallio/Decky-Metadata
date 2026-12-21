import { callable } from "@decky/api";

export type PlaytimeGame = { id: string; name: string };
export type PlaytimeSession = {
  sessionId?: string;
  date: string;
  duration: number;
  migrated: string | null;
  checksum: string | null;
  deviceId?: string;
};
export type UpdateSessionRequest = {
  session_id: string;
  date_time: string;
  duration: number;
  tz_offset_min?: number | null;
};
export type UpdateSessionResult = {
  sessionId: string;
  replacedRemote: boolean;
};
export type DeleteGameResult = {
  deleted: number;
};
export type CleanupShortSessionsResult = {
  count: number;
  seconds: number;
  token: string;
};
export type AddTimeRequest = {
  steam_user_id: string;
  started_at: number;
  ended_at: number;
  game_id: string;
  game_name: string;
  tz_offset_min: number;
};
export type PlaytimeScope = "device" | "all";
export type PlaytimeGameStats = { game: PlaytimeGame; totalTime: number };
export type PlaytimeOverallStats = PlaytimeGameStats & {
  linkedNames?: Record<string, string | null>;
  totalSessions: number;
  lastSession: PlaytimeSession | null;
};
export type PlaytimeInformation = PlaytimeGameStats & {
  lastPlayedDate: string | null;
  aliasesId: string | null;
};
export type PlaytimePeriodStats = PlaytimeGameStats & {
  lastPlayedDate: string | null;
  aliasesId: string | null;
};
export type DailyStatistics = {
  data: Array<{
    date: string;
    games: Array<PlaytimeGameStats & { sessions: PlaytimeSession[]; lastSession: PlaytimeSession | null }>;
    total: number;
  }>;
  hasPrev: boolean;
  hasNext: boolean;
  /** Nearest day outside the range that the report would show sessions for. */
  prevDay: string | null;
  nextDay: string | null;
};
export type GameSessionSort = "newest" | "oldest" | "longest";
export type GameSessionsPage = {
  sessions: PlaytimeSession[];
  offset: number;
  limit: number;
  total?: number;
  hasPrev: boolean;
  hasNext: boolean;
};
export type TrackingStatus = "default" | "pause" | "hidden" | "ignore";
export type TrackingConfig = { gameId: string; gameName: string | null; status: TrackingStatus };
export type GameAssociationCandidate = { game: PlaytimeGame; duration: number; devices: string[] };
export type AssociationError = { success: false; error: { code: string; message: string } };
export type AssociationMutationResult = { success: true } | AssociationError;
export type GameAssociationMember = { gameId: string; gameName: string };
export type GameAssociationComponent = {
  anchorGameId: string;
  expectedParentGameId: string | null;
  existingMembers: GameAssociationMember[];
  fingerprint: string;
  status: string;
  aliases: string[];
};
export type GameAssociationComponentResult =
  | { success: true; data: GameAssociationComponent }
  | AssociationError;
export type ConfirmGameAssociationResult =
  | {
      success: true;
      data: GameAssociationComponent & {
        proposedParent: GameAssociationMember;
        selectedMembers: GameAssociationMember[];
        confirmedParent: GameAssociationMember;
      };
    }
  | AssociationError;
export type GameAssociation =
  | { role: "child"; parentGameId: string; parentGameName: string | null | "[Unknown]" }
  | { role: "parent"; children: Array<{ gameId: string; gameName: string | null | "[Unknown]" }> }
  | null;
export type GameAssociationRecord = {
  parentGameId: string;
  parentGameName: string;
  childGameId: string;
  childGameName: string;
  createdAt: string | null;
};

export const setCurrentUser = callable<[steamId: string], null>("playtime_set_current_user");
export const clearCurrentUser = callable<[], null>("playtime_clear_current_user");
export const getCurrentUser = callable<[], string | null>("playtime_get_current_user");
export const addTime = callable<[request: AddTimeRequest], null>("playtime_add_time");
export const applyManualTimeCorrection = callable<[
  entries: Array<{ game: PlaytimeGame; time: number }>,
], null>("playtime_apply_manual_time_correction");
export const deleteSession = callable<[sessionId: string], boolean>("playtime_delete_session");
export const updateSession = callable<[request: UpdateSessionRequest], UpdateSessionResult>("playtime_update_session");
export const deleteGame = callable<[gameId: string], DeleteGameResult>("playtime_delete_game");
export const cleanupShortSessions = callable<[
  gameId: string | null,
  token: string | null,
], CleanupShortSessionsResult>("playtime_cleanup_short_sessions");
export const getGamesDictionary = callable<[], Array<{
  game: PlaytimeGame;
  files: string[];
}>>("playtime_get_games_dictionary");
export const getAllTrackingConfigs = callable<[], TrackingConfig[]>("playtime_get_all_tracking_configs");
export const setGameTrackingStatus = callable<[
  request: { game_id: string; status: TrackingStatus },
], boolean>("playtime_set_game_tracking_status");
export const removeGameTrackingStatus = callable<[gameId: string], boolean>("playtime_remove_game_tracking_status");
export const getGameTrackingStatus = callable<[gameId: string], TrackingStatus>("playtime_get_game_tracking_status");
export const dailyStatisticsForPeriod = callable<[
  request: { start_date: string; end_date: string; game_id?: string | null },
  scope?: PlaytimeScope,
], DailyStatistics>("playtime_daily_statistics_for_period");
export const statisticsForLastTwoWeeks = callable<[
  scope?: PlaytimeScope,
], PlaytimePeriodStats[]>("playtime_statistics_for_last_two_weeks");
export const fetchPlaytimeInformation = callable<[
  scope?: PlaytimeScope,
], PlaytimeInformation[]>("playtime_fetch_playtime_information");
export const perGameOverallStatistics = callable<[
  scope?: PlaytimeScope,
], PlaytimeOverallStats[]>("playtime_per_game_overall_statistics");
export const trackingGameTotals = callable<[], Array<{ gameId: string; totalTime: number }>>("playtime_tracking_game_totals");
export const gameSessions = callable<[
  gameId: string,
  startDate?: string | null,
  endDate?: string | null,
  scope?: PlaytimeScope,
  offset?: number,
  limit?: number,
  sort?: GameSessionSort,
], GameSessionsPage>("playtime_game_sessions");
export const allTimeSummary = callable<[scope?: PlaytimeScope], {
  active_days: number;
  first_sessions: Record<string, string>;
}>("playtime_all_time_summary");
export const getAssociationCandidates = callable<[], GameAssociationCandidate[]>("playtime_get_association_candidates");
export const createGameAssociation = callable<[
  request: { parent_game_id: string; child_game_id: string },
], AssociationMutationResult>("playtime_create_game_association");
export const getGameAssociationComponent = callable<[gameId: string], GameAssociationComponentResult>("playtime_get_game_association_component");
export const confirmGameAssociationComponent = callable<[
  request: {
    anchor_game_id: string;
    proposed_parent_game_id: string;
    proposed_parent_game_name: string;
    expected_parent_game_id: string | null;
    expected_fingerprint: string;
    selected_members: Array<{ game_id: string; game_name: string }>;
  },
], ConfirmGameAssociationResult>("playtime_confirm_game_association_component");
export const detachGameAssociationMember = callable<[gameId: string], AssociationMutationResult>("playtime_detach_game_association_member");
export const dissolveGameAssociationComponent = callable<[gameId: string], AssociationMutationResult>("playtime_dissolve_game_association_component");
export const getAllGameAssociations = callable<[], GameAssociationRecord[]>("playtime_get_all_game_associations");

export type PlaytimeCoverRequest = {
  game_id: string;
  name: string;
  allow_online?: boolean;
};
export type PlaytimeCoversResult = {
  covers: Record<string, string>;
};
export const resolveCovers = callable<[requests: PlaytimeCoverRequest[]], PlaytimeCoversResult>("playtime_resolve_covers");

export type PlaytimeImportScan = {
  available: boolean;
  accounts: Array<{
    steam_id: string;
    sessions: number;
    games: number;
    last_played: string | null;
    already_imported: boolean;
  }>;
  legacy: null | { present: true; sessions: number; games: number; claimed_by: string | null; already_imported?: boolean };
};
export type PlaytimeImportReport = {
  sources: Array<{ source: string; target: string; rows: number; status: string }>;
};
export const importScan = callable<[], PlaytimeImportScan>("playtime_import_scan");
export const importRun = callable<[
  request: { accounts: string[]; legacy_target: string | null },
], PlaytimeImportReport>("playtime_import_run");

export type PlaytimeSyncPeer = { device_id: string; rows: number; status: string; error: string | null; device_name: string | null };
export type PlaytimeSyncStatus = {
  device_id: string;
  device_name: string | null;
  mode: "none" | "folder" | "r2";
  folder: {
    folder_id: string | null;
    path: string | null;
    default_path: string | null;
    exists: boolean;
    peer_file_count: number;
  };
  r2: { configured: boolean; bucket: string | null; endpoint_host: string | null };
  peers: Array<{ device_id: string; imported_at: number; mtime: number; device_name: string | null }>;
  last_publish_at: number | null;
  last_sync_at: number | null;
  last_error: string | null;
};
export type FolderSyncSetupRequest = { path?: string | null };
export type FolderSyncSetupResult = { folder_id: string; path: string; default_path: string };
export type R2ConfigSummary = { bucket: string; endpoint_host: string | null; access_key_prefix: string };
export type R2TestResult = { ok: true } | { ok: false; error: string };
export type SyncRunResult = { published: boolean; peers: { peers: PlaytimeSyncPeer[] } };
export const syncStatus = callable<[], PlaytimeSyncStatus>("playtime_sync_status");
export const setSyncDeviceName = callable<[name: string | null], { device_name: string | null }>("playtime_sync_set_device_name");
export const syncFolderSetup = callable<[request?: FolderSyncSetupRequest], FolderSyncSetupResult>("playtime_sync_folder_setup");
export const syncR2ImportConfig = callable<[filePath: string], R2ConfigSummary>("playtime_sync_r2_import_config");
export const syncR2Test = callable<[], R2TestResult>("playtime_sync_r2_test");
export const syncDisconnect = callable<[], { mode: "none" }>("playtime_sync_disconnect");
export const syncNow = callable<[], SyncRunResult>("playtime_sync_now");

export type PlaytimeBackupFormat = "zip" | "json" | "csv";
export type PlaytimeBackupExportResult = {
  path: string;
  filename: string;
  format: PlaytimeBackupFormat;
  bytes: number;
  games: number;
  sessions: number;
  finished_games: number;
  covers: number;
};
export type PlaytimeBackupInspectResult = {
  format: "zip" | "db";
  games: number;
  sessions: number;
  finished_games: number;
  covers: number;
  steam_id: string | null;
  created_at: string | null;
};
export type PlaytimeBackupRestoreMode = "merge" | "replace";
export type PlaytimeBackupRestoreResult = {
  mode: PlaytimeBackupRestoreMode;
  safety_backup_path: string;
  games: number;
  sessions: number;
  finished_games: number;
  covers: number;
};
export const backupExport = callable<[format: PlaytimeBackupFormat, destDir?: string | null], PlaytimeBackupExportResult>("playtime_backup_export");
export const backupInspect = callable<[filePath: string], PlaytimeBackupInspectResult>("playtime_backup_inspect");
export const backupRestore = callable<[filePath: string, mode: PlaytimeBackupRestoreMode], PlaytimeBackupRestoreResult>("playtime_backup_restore");
