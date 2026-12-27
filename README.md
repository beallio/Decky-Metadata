# Decky Metadata

[![Latest release](https://img.shields.io/github/v/release/beallio/Decky-Metadata)](https://github.com/beallio/Decky-Metadata/releases/latest)
[![License: GPL-3.0-or-later](https://img.shields.io/badge/license-GPL--3.0--or--later-blue)](LICENSE)

Decky Metadata brings Steam game details, artwork tools, finished game badges, and play-time tracking to SteamOS Gaming Mode. For non-Steam games, it adds descriptions, release dates, news, community posts, compatibility badges, and controller layouts from the matching Steam game without touching your existing artwork. For both Steam and non-Steam games, it adds a built-in SteamGridDB & Official Steam artwork browser (with cropping and logo positioning), finished game indicators, ProtonDB ratings, HowLongToBeat times, play-time tracking, game trailers, and Steam's mini achievement progress bar.

![Decky Metadata Settings page on the Metadata tab showing automatic matching and Steam text language controls](assets/decky-metadata-settings.png?cacheBuster=2026122102)

## Install

You need SteamOS Gaming Mode and [Decky Loader](https://decky.xyz/) (standard Decky Loader or the [beallio fork](https://github.com/beallio/decky-loader)).

1. Open the [latest release](https://github.com/beallio/Decky-Metadata/releases/latest) and download `Decky-Metadata.zip`. Do not unzip it.
2. Open the Quick Access Menu (`...`) and select **Decky**.
3. Open Decky Loader settings, then select **Developer**.
4. Under **Install Plugin from ZIP File**, select **Browse**, choose `Decky-Metadata.zip`, and select **Install**.

See the [installation guide](docs/help/installation.md) if you need help.

## Get started

Open the Quick Access Menu, select **Decky**, and choose **Decky Metadata** to open Settings directly. Settings uses Steam-style side tabs, and changes apply immediately. Press **B** to return from a settings page to the tab list, then press **B** again to close Settings and return to the Decky Quick Access Menu.

To match or customize a game, open **Edit Metadata...** from the Library card's **Options** menu or the gear icon on the game page. On **Game Match**, search Steam or enter a Steam App ID or store link. Review the match; for search results, select **Apply** before **Save** (or press **X**). You can also rename shortcuts under **Shortcut Name** and restore the original name later.

Under **Settings → Metadata**, **Match games automatically** is on by default. Turn it off to stop new matches when you open a game or receive news. Your edits stay, and games with saved Steam matches still get news.

Use **Refresh metadata** to fill missing details without changing saved Steam App IDs. For games without an ID, Refresh and automatic news matching try your **Steam text language**, then English. They check the US store first, then your account's store if needed. To update a complete entry, use **Edit Metadata... → Game Match**. Its name search uses the US store in English. See [matching and editing games](docs/help/editing-games.md).

![Decky Metadata editor on Game Match for a non-Steam game with the action to load Steam text in another language](assets/decky-metadata-editor.png?cacheBuster=2026122102)

## Features

### Game details and links

For matched non-Steam games, **Game Info** shows the description, release date, developer, publisher, feature tags, and SteamOS compatibility status. It also shows links to the Steam Store, DLC, Community Hub, Points Shop, Discussions, and Guides when available. Your custom artwork stays in place.

If Steam cannot provide details in the country you connect from, Decky Metadata tries your Steam account's store country, then the United States. **Game Info** hides the **Store** link if Steam does not sell the game in your account's country or has removed it from sale. See [editing games](docs/help/editing-games.md).

![Game Info details, compatibility, and links for Wobbly Life](assets/decky-metadata-gameinfo-top.png?cacheBuster=20261203)

### Artwork browser, Crop & fit, and Logo position

Open **Edit Metadata... → Artwork** on any Steam or non-Steam game to browse community artwork from SteamGridDB or apply official Steam artwork across **Cover**, **Wide cover**, **Hero background**, **Game logo**, and **Game icon** slots. Switch slots with **L1**/**R1**, apply with **A**, filter with **X**, switch SteamGridDB games with **Y**, or press **Options** for image actions.

![Artwork browser for Wobbly Life showing Official and SteamGridDB covers](assets/decky-metadata-artwork-browser.png?cacheBuster=20261203)

- **Crop & fit:** From any static Cover, Wide cover, or Hero image's **Options** menu, pan with the D-pad or stick, zoom with **L1**/**R1**, and cycle **Fill**, **Blur**, or **Dark** edge modes with **X**. Hero crops preview your game's live logo, Play bar, and HLTB layout.
- **Logo position & Manage:** Pick local image files, apply transparent placeholders, lock games against automatic artwork changes, and move or resize the hero logo with a live Game View preview.

![Crop & fit modal for a Hero background with live Steam Game View overlay](assets/decky-metadata-crop-modal.png?cacheBuster=20261203)

![Logo position editor with live Game View preview and snap points](assets/decky-metadata-logo-positioner.png?cacheBuster=20261203)

Customize artwork settings (matching recents capsule, optional SteamGridDB API key, tab order, automatic Official Steam artwork, translucent header, author/size labels) under **Settings → Artwork**. See [editing games](docs/help/editing-games.md) for full controls.

### Compatibility status

Show the matching Steam game's compatibility rating on non-Steam games, or choose a default or per-game label. Custom labels are for personal organization and do not reflect Valve testing. To let Steam show its own status instead, turn this off under **Settings → Compatibility status**. See [choosing a compatibility status](docs/help/compatibility-status.md).

### ProtonDB ratings

Turn on **Enable ProtonDB badges** under **Settings → ProtonDB badges** (off by default) to display community ratings (**Platinum**, **Gold**, **Silver**, **Bronze**, **Borked**) on Home covers, Library covers, game pages, and Steam Store pages. Select a game-page badge or Store box to read ProtonDB reports. See the [ProtonDB guide](docs/help/protondb-badges.md).

![ProtonDB tier icons on Steam Library game covers](assets/decky-metadata-protondb-badges.png?cacheBuster=20261003)

![Store info row with How Long To Beat times and the ProtonDB rating for Brotato](assets/decky-metadata-store-row.png?cacheBuster=20261115)

### Finished game badges

Mark any Steam or non-Steam game as **Finished** from the game's **Options** context menu, **Edit Metadata... → Details → Completion**, PlayTime reports, or the Game Activity header. Finished badges appear on Home covers, Library covers (including collections), and PlayTime report thumbnails, and sync across devices with PlayTime. Choose from 5 indicator styles (Corner medallion, Top banner, Corner sash, Frosted pill, Award ribbon tab), top corner placement (auto-swapping with ProtonDB badges), 6 icons, opacity, focus-only mode, custom accent colors, and an optional context menu toggle under **Settings → Finished badges**. See [mark games as finished](docs/help/finished-badges.md).

![Finished game badges on Steam Library covers](assets/decky-metadata-finished-badges.png?cacheBuster=20261216)

### HowLongToBeat times

Turn on **Show HowLongToBeat times** under **Settings → HLTB times** (off by default) to see Main Story, Main + Extras, Completionist, and All Styles completion times on Library game pages and Steam Store pages. Includes Clean Gameview-matched styles, appearance options, automatic fallback matching for standalone episodes and mods, and per-game HLTB search with a modifier filter (**Base games**, **All**, **Only DLC**, **Only mods**, **Only hacks**) in **Edit Metadata... → HowLongToBeat**. When enabled, only game titles and HowLongToBeat IDs are sent to howlongtobeat.com (never your Steam account or library). See the [HLTB guide](docs/help/hltb.md).

![HowLongToBeat completion times on the Hades game page](assets/decky-metadata-hltb.png?cacheBuster=20261203)

### Play-time tracking

Turn on PlayTime under **Settings → PlayTime** to track time for Steam and non-Steam games, view reports, back up or export your history, and manage individual games. PlayTime is off by default. When enabled, you can also jump straight to a played game's Activity screen via **PlayTime Activity...** in its **Options** menu (toggleable under **Settings → PlayTime**). See the [PlayTime guide](docs/help/playtime.md) and [sync guide](docs/help/playtime-sync.md) to sync across devices with **Folder sync** (Syncthing, Dropbox, Nextcloud, rclone, etc.) or **Cloudflare R2**.

![PlayTime Monthly report showing playtime share, daily bars, and games list](assets/decky-metadata-playtime-reports.png?cacheBuster=20261216)

![PlayTime Game Activity showing yearly breakdown, sessions, and Finished toggle](assets/decky-metadata-playtime-activity.png?cacheBuster=20261216)

In a report, use the D-pad to select a day or game. Press **A** to open it and **B** to return to your place in the report. Press **X** to filter the game list (including by **Finished** status), **Y** to sort, and **Menu** for **More actions** such as **Refresh**. Correct totals under **Manage playtime**, clean up accidental short sessions under 60 seconds, combine versions under **Linked games**, and create full `.zip` backups or `.json`/`.csv` exports under **Backup & export**.

### Game trailers

Turn on **Enable trailers** under **Settings → Game trailers** (off by default) to play game trailers over hero artwork on game pages and muted previews behind the Home carousel. Trailers stream from Steam first (with IGN fallback) and never alter your saved artwork. See [watching game trailers](docs/help/game-trailers.md).

![Hades artwork giving way to a game trailer on Steam Deck](assets/decky-metadata-trailers.webp?cacheBuster=202610011846)

### Mini achievements

Turn on **Enable mini achievements** under **Settings → Mini achievements** (off by default) to restore Steam's compact **ACHIEVEMENTS** progress bar beside Play Time on Steam game pages. See [mini-achievements help](docs/help/updates-and-troubleshooting.md#mini-achievements).

![Steam's mini achievement progress bar on Brotato](assets/decky-metadata-mini-achievements.png?cacheBuster=20261203)

### Community posts, news, and controller layouts

Matched non-Steam games can show Steam Community posts (with IGN screenshots as a fallback), Steam Activity news (falling back to English when a translation is not available), and recommended, official, and community controller layouts alongside your own templates. You can rate news posts up or down with your Steam account. See [community posts and news](docs/help/community-and-news.md) and [using controller layouts](docs/help/controller-layouts.md).

![Steam Community content for Warhammer 40,000: Space Marine](assets/decky-metadata-community.png?cacheBuster=202610011846)

![Steam activity news for Warhammer 40,000: Space Marine](assets/decky-metadata-activity-news.png?cacheBuster=202610011846)

![Controller layouts for Warhammer 40,000: Space Marine](assets/decky-metadata-controller-layouts.png?cacheBuster=202610011846)

## Languages

In the Quick Access Menu, open **Decky → Decky Metadata**. In **Settings → Metadata**, set **Steam text language** to **Use Steam language** (the default) or choose a language such as English. This controls Steam descriptions, genres, and news for matched non-Steam games. Game names, developers, publishers, release dates, and IGN details stay in English.

Changing the setting does not replace saved descriptions. If a saved Steam match has text in a different language, open **Edit Metadata... → Game Match** and select **Load Steam text in** *your chosen language*, then select **Save**. This action appears only when the saved text uses a different language. See [choosing a Steam text language](docs/help/editing-games.md#choose-a-steam-text-language).

Decky Metadata's menus and messages still follow your Steam language. The plugin includes translations for 25 languages (English, Albanian, Arabic, Bulgarian, Chinese Simplified & Traditional, Czech, Dutch, Finnish, French, Georgian, German, Greek, Italian, Japanese, Korean, Polish, Portuguese Brazil & Portugal, Romanian, Russian, Spanish, Swedish, Turkish, and Ukrainian). Non-English translations are machine-translated and corrections are welcome. **Steam text language** offers Steam's supported text languages instead; it does not include Arabic, so with **Use Steam language** and an Arabic Steam interface, Steam text falls back to English.

## Updates and help

- **Guides:** Browse all [user help guides](docs/help/README.md) for detailed settings, troubleshooting, and tips.
- **Updates & Logs:** Open **Updates** in Settings to check for new versions (or switch to the Development channel), and check **Logs** and **Versions** if you need to report an issue. See [updates and troubleshooting](docs/help/updates-and-troubleshooting.md).
- **Changes:** See [CHANGELOG.md](CHANGELOG.md) for release history.

The screenshots above show examples from SteamOS Gaming Mode; artwork and layout may vary with your games and installed themes.

## License and credits

Decky Metadata is licensed under the [GNU General Public License v3.0 or later](LICENSE).

It is a fork of [Playhub Metadata](https://github.com/LoZazaMastro/Playhub-Metadata) by ZazaMastro and started from the [Decky Plugin Template](https://github.com/SteamDeckHomebrew/decky-plugin-template). HowLongToBeat times follow [HLTB for Deck](https://github.com/morwy/hltb-for-deck) by hulkrelax, morwy, and contributors (MIT). The game-menu integration is based on [decky-steamgriddb](https://github.com/SteamGridDB/decky-steamgriddb) by the SteamGridDB project.
