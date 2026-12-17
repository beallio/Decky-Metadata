type SteamPersonaGlobals = {
  App?: {
    m_CurrentUser?: {
      strSteamID?: string;
      strPersonaName?: string;
      strAccountName?: string;
    };
  };
  friendStore?: {
    self?: {
      display_name?: string;
      persona?: {
        m_strPlayerName?: string;
        m_steamid?: { ConvertTo64BitString?: () => string };
      };
    };
  };
};

/** Resolve the active Steam account's persona name when available, falling back to SteamID64. */
export function steamUserDisplayName(steamId: string): string {
  try {
    const globals = globalThis as unknown as SteamPersonaGlobals;
    const current = globals.App?.m_CurrentUser;
    const self = globals.friendStore?.self;
    const currentId = current?.strSteamID || self?.persona?.m_steamid?.ConvertTo64BitString?.();
    if (currentId && currentId === steamId) {
      const name = current?.strPersonaName?.trim()
        || self?.persona?.m_strPlayerName?.trim()
        || self?.display_name?.trim()
        || current?.strAccountName?.trim();
      if (name) return name;
    }
  } catch {
    // Steam globals may be absent outside Gaming Mode.
  }
  return steamId;
}
