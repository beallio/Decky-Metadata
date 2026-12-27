# Release screenshots

These images are captured from SteamOS Gaming Mode with controller glyphs
in the footer via `scripts/deck/screenshot.sh`, visually verified under
`$TMPDIR/Decky-Metadata`, and then copied here. Keep the stable filenames so
README links remain reproducible.

The footer must show Steam Deck buttons. On the VM, first run
`systemctl --user stop steamdeck-vm-gamepad.service`; its virtual controller makes
Steam show Xbox buttons. Start it again after the capture.

- `decky-metadata-settings.png` — Settings page on the **Metadata** tab showing the automatic matching and Steam text language controls, the modern sidebar (including **Artwork**, **Finished badges**, and **PlayTime**), and the footer. Captured in a SteamOS VM.
- `decky-metadata-compatibility-settings.png` — **Settings → Compatibility status** tab showing the **Show compatibility status on non-Steam games** switch, **Default compatibility status**, and **Apply default to**. Captured in a SteamOS VM.
- `decky-metadata-editor.png` — metadata editor on the **Game Match** tab showing the action to load Steam text in another language, with the modern sidebar (including **PlayTime**). Captured in a SteamOS VM.
- `decky-metadata-editor-details.png` — **Details** tab in Edit Metadata scrolled to **Store Categories** and the **Completion → Finished game** subsection.
- `decky-metadata-gameinfo-top.png` — the **Game Info** page for Wobbly Life showing cover art, description, developer/publisher/release date, categories, SteamOS Compatibility, and quick-link buttons.
- `decky-metadata-gameinfo-localized.png` — **Game Info** showing a translated Steam description. Captured in a SteamOS VM.
- `decky-metadata-artwork-browser.png` — the built-in **Artwork** browser for Wobbly Life with auto-collapsed icon rail, `L1`/`R1` slot tabs, `OFFICIAL` badge, and SteamGridDB covers.
- `decky-metadata-crop-modal.png` — the **Crop & fit** modal for a Hero background with live Steam Game View logo, HLTB guide, and Play bar guide overlays.
- `decky-metadata-logo-positioner.png` — the **Logo position** editor with live Game View miniature, five snap anchor points, and overlay guides.
- `decky-metadata-finished-badges.png` — Library cover grid showing Finished cover badges and Steam Deck footer buttons.
- `decky-metadata-finished-settings.png` — **Settings → Finished badges** tab showing enable, context menu, and cover options.
- `decky-metadata-hltb.png` — HowLongToBeat completion times on the Hades game page.
- `decky-metadata-hltb-search.png` — **Edit Metadata → HowLongToBeat** showing manual search and the **Search filter** modifier dropdown.
- `decky-metadata-playtime-settings.png` — **Settings → PlayTime** tab showing active account, enable toggle, context menu toggle, and Reports & tools.
- `decky-metadata-playtime-reports.png` — PlayTime **Monthly** report showing playtime share, daily bar chart, and games list with Finished cover banner.
- `decky-metadata-playtime-activity.png` — PlayTime **Game Activity** page showing hero cover, yearly breakdown, sessions, and active Finished button.
- `decky-metadata-playtime-manage.png` — PlayTime **Manage playtime** page showing tracked games, **Add library game**, and **Clean up short sessions**.
- `decky-metadata-playtime-folder-sync.png` — **Configure folder sync** modal showing condensed top instructions, sync folder path, and Choose folder.
- `decky-metadata-trailers.webp` — animated: a Hades trailer plays in the header above the HLTB times and Play button.
- `decky-metadata-mini-achievements.png` — Steam's native `ACHIEVEMENTS` progress row (`80/179`) beside Play Time on Brotato.
- `decky-metadata-activity-news.png` — Steam Activity news for a matched shortcut.
- `decky-metadata-news-rating.png` — bottom of a Steam news post showing the **Rate Up** and thumbs-down buttons. Captured in a SteamOS VM.
- `decky-metadata-community.png` — Steam Community Content cards (video and screenshot) for a matched shortcut.
- `decky-metadata-controller-layouts.png` — the Load new Layout screen on the **Community Layouts** tab for a matched shortcut.
- `decky-metadata-protondb-badges.png` — community tier icons on the Library cover grid.
- `decky-metadata-store-row.png` — the Store info row on the Steam Store page for Brotato, with the **How Long To Beat** and **ProtonDB** boxes.
