import { callable } from "@decky/api";

export type PlaytimeGame = { id: string; name: string };
export type PlaytimeSession = {
  date: string;
  duration: number;
  migrated: string | null;
  checksum: string | null;
  deviceId?: string;
};
export type PlaytimeChecksum = {
  game_id: string;
  checksum: string;
  algorithm: string;
  chunk_size: number;
  created_at?: string | null;
  updated_at?: string | null;
};
export type PlaytimeChecksumEntry = {
  game: PlaytimeGame;
  checksum: string;
  algorithm: string;
  chunkSize: number;
  createdAt: string | null;
  updatedAt: string | null;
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
};
export type GameSessionsPage = {
  sessions: PlaytimeSession[];
  offset: number;
  limit: number;
  hasPrev: boolean;
  hasNext: boolean;
};
export type TrackingStatus = "default" | "pause" | "hidden" | "ignore";
export type TrackingConfig = { gameId: string; gameName: string | null; status: TrackingStatus };
export type GameAssociationCandidate = { game: PlaytimeGame; duration: number };
export type AssociationError = { success: false; code: string; message: string };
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
export const getGame = callable<[gameId: string], PlaytimeGameStats | null>("playtime_get_game");
export const getGamesDictionary = callable<[], Array<{
  game: PlaytimeGame;
  files: PlaytimeChecksumEntry[];
}>>("playtime_get_games_dictionary");
export const hasDataBeforeBatch = callable<[
  requests: Array<{ date: string; game_id?: string | null }>,
], boolean[]>("playtime_has_data_before_batch");
export const getAllTrackingConfigs = callable<[], TrackingConfig[]>("playtime_get_all_tracking_configs");
export const setGameTrackingStatus = callable<[
  request: { game_id: string; status: TrackingStatus },
], boolean>("playtime_set_game_tracking_status");
export const removeGameTrackingStatus = callable<[gameId: string], boolean>("playtime_remove_game_tracking_status");
export const getGameTrackingStatus = callable<[gameId: string], TrackingStatus>("playtime_get_game_tracking_status");
export const saveGameChecksum = callable<[checksum: PlaytimeChecksum], null>("playtime_save_game_checksum");
export const saveGameChecksumBulk = callable<[checksums: PlaytimeChecksum[]], null>("playtime_save_game_checksum_bulk");
export const removeGameChecksum = callable<[
  request: { game_id: string; checksum: string },
], null>("playtime_remove_game_checksum");
export const removeAllGameChecksum = callable<[gameId: string], null>("playtime_remove_all_game_checksum");
export const removeAllChecksums = callable<[], number>("playtime_remove_all_checksums");
export const getGamesChecksum = callable<[], PlaytimeChecksumEntry[]>("playtime_get_games_checksum");
export const linkGameToGameWithChecksum = callable<[
  childGameId: string,
  parentGameId: string,
], null>("playtime_link_game_to_game_with_checksum");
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
export const shortPerGameOverallStatistics = callable<[
  scope?: PlaytimeScope,
], PlaytimeOverallStats[]>("playtime_short_per_game_overall_statistics");
export const gameSessions = callable<[
  gameId: string,
  startDate?: string | null,
  endDate?: string | null,
  scope?: PlaytimeScope,
  offset?: number,
  limit?: number,
], GameSessionsPage>("playtime_game_sessions");
export const getAssociationCandidates = callable<[], GameAssociationCandidate[]>("playtime_get_association_candidates");
export const createGameAssociation = callable<[
  request: { parent_game_id: string; child_game_id: string },
], AssociationMutationResult>("playtime_create_game_association");
export const getGameAssociationComponent = callable<[
  request: { anchor_game_id: string },
], GameAssociationComponentResult>("playtime_get_game_association_component");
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
export const detachGameAssociationMember = callable<[
  request: { child_game_id: string },
], AssociationMutationResult>("playtime_detach_game_association_member");
export const dissolveGameAssociationComponent = callable<[
  request: { anchor_game_id: string },
], AssociationMutationResult>("playtime_dissolve_game_association_component");
export const removeGameAssociation = callable<[childGameId: string], AssociationMutationResult>("playtime_remove_game_association");
export const getAllGameAssociations = callable<[], GameAssociationRecord[]>("playtime_get_all_game_associations");
export const getGameAssociation = callable<[gameId: string], GameAssociation>("playtime_get_game_association");
export const canGameBeParent = callable<[gameId: string], boolean>("playtime_can_game_be_parent");
export const canGameBeChild = callable<[gameId: string], boolean>("playtime_can_game_be_child");

export type PlaytimeImportScan = {
  available: boolean;
  accounts: Array<{
    steam_id: string;
    sessions: number;
    games: number;
    last_played: string | null;
    already_imported: boolean;
  }>;
  legacy: null | { present: true; sessions: number; games: number; claimed_by: string | null };
};
export type PlaytimeImportReport = {
  sources: Array<{ source: string; target: string; rows: number; status: string }>;
};
export const importScan = callable<[], PlaytimeImportScan>("playtime_import_scan");
export const importRun = callable<[
  request: { accounts: string[]; legacy_target: string | null },
], PlaytimeImportReport>("playtime_import_run");

export type PlaytimeResolutionRequest = {
  launcherKind: "direct" | "heroic" | "lutris" | "bottles" | "emudeck-srm" | "flatpak" | "unknown";
  classificationStatus: "recognized" | "unknown" | "ambiguous";
  normalized: {
    flatpakAppId: string | null;
    shortcutExe: string | null;
    shortcutLaunchOptions: string | null;
    shortcutStartDir: string | null;
    executableTokens: string[];
    launchOptionTokens: string[];
    startDirTokens: string[];
    commandTokens: string[];
  };
  metadataCandidates: string[];
};
export type PlaytimeResolutionResult = {
  launcherKind: string;
  classificationStatus: string;
  metadataStatus: string;
  payloadStatus: string;
  payloadKind: string;
  provenance: string;
  reasonCode: string | null;
  payloadPath: string | null;
};
export type PlaytimeResolutionBatch = { results: PlaytimeResolutionResult[]; error: string | null };
export type PlaytimeChecksumResult = {
  checksum: string | null;
  status: "ready" | "missing_metadata" | "unsupported_shortcut" | "payload_unavailable" | "hash_failure";
  reasonCode: string | null;
};
export type PlaytimeShortcutDetails =
  | { status: "success"; details: { strShortcutExe: string; strShortcutLaunchOptions: string; strShortcutStartDir: string; strFlatpakAppID: string } }
  | { status: "failure"; reason: "missing-details" | "callback-error" };
export const getGameChecksum = callable<[
  evidence: { appId: number },
  steamUserId?: string,
], PlaytimeChecksumResult>("playtime_get_game_checksum");
export const resolveGamePayloads = callable<[
  requests: PlaytimeResolutionRequest[],
], PlaytimeResolutionBatch>("playtime_resolve_game_payloads");
export const isFlatpakAppInstalled = callable<[flatpakAppId: string], boolean>("playtime_is_flatpak_app_installed");
export const getShortcutAppDetails = callable<[
  appId: number,
  steamUserId?: string,
], PlaytimeShortcutDetails>("playtime_get_shortcut_app_details");

export type PlaytimeSyncPeer = { device_id: string; rows: number; status: string; error: string | null };
export type PlaytimeSyncStatus = {
  device_id: string;
  mode: "none" | "syncthing" | "r2";
  syncthing: { detected: boolean; folder_id: string | null; path: string | null; device_ids: string[] };
  r2: { configured: boolean; bucket: string | null; endpoint_host: string | null };
  peers: Array<{ device_id: string; imported_at: number; mtime: number }>;
  last_publish_at: number | null;
  last_sync_at: number | null;
  last_error: string | null;
};
export type SyncthingDetection =
  | { detected: false; devices: [] }
  | { detected: true; my_id: string; devices: Array<{ device_id: string; name: string }> };
export type SyncthingSetupRequest = { device_ids: string[]; path?: string | null };
export type SyncthingSetupResult = { folder_id: string; path: string; device_ids: string[] };
export type R2ConfigSummary = { bucket: string; endpoint_host: string | null; access_key_prefix: string };
export type R2TestResult = { ok: true } | { ok: false; error: string };
export type SyncRunResult = { published: boolean; peers: { peers: PlaytimeSyncPeer[] } };
export const syncStatus = callable<[], PlaytimeSyncStatus>("playtime_sync_status");
export const syncSyncthingDetect = callable<[], SyncthingDetection>("playtime_sync_syncthing_detect");
export const syncSyncthingSetup = callable<[request: SyncthingSetupRequest], SyncthingSetupResult>("playtime_sync_syncthing_setup");
export const syncR2ImportConfig = callable<[filePath: string], R2ConfigSummary>("playtime_sync_r2_import_config");
export const syncR2Test = callable<[], R2TestResult>("playtime_sync_r2_test");
export const syncDisconnect = callable<[], { mode: "none" }>("playtime_sync_disconnect");
export const syncNow = callable<[], SyncRunResult>("playtime_sync_now");
