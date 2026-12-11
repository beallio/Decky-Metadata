# Runbook: On-Device Verification

Every frontend change that touches Steam patching must be verified on the Deck
before `dev` is considered good. Local gates cover type checking, builds,
frontend/backend tests, shim syntax, and version drift; they do not
exercise the live Steam tree. Report unrun live checks and their prerequisites
in chat. Run the applicable checks below before integration.

## Tooling (committed — do not recreate ad hoc)

All under `scripts/deck/`. Assumes SSH alias `steamdeck` (override
`DECKY_DECK_HOST`) and CEF debugging enabled on device
(`~/.steam/steam/.cef-enable-remote-debugging`, port 8080).

| Tool | Purpose |
| --- | --- |
| `tunnel.sh up\|down\|status` | SSH tunnel `localhost:18081` → deck debugger |
| `cdp.py list\|eval\|reload\|wait-ready\|input\|screenshot` | Python CDP client; `eval` accepts inline JS, `@file`, or `-`, with `--var KEY=VALUE` for snippet parameters. `input [<target>] <key>…` uses the existing synthetic controller keys. Screenshots stay below `DECKY_TMP_ROOT`, defaulting to `${TMPDIR}/Decky-Metadata`. |
| `screenshot.sh OUTPUT.png [TARGET]` | Opens the debugger tunnel and captures a PNG in the configured evidence root's `screenshots` directory; defaults to `Steam Big Picture Mode` and accepts the active visual `QuickAccess_uid*` target. |
| `deploy.sh [--no-build]` | build → scp `dist/index.js` → hard reload → wait ready. A plain Decky reload does NOT bust the CEF cache; only the hard reload (or full Steam restart) does |
| `install_release.sh <tag> [auto\|update\|downgrade]` | install a published GitHub release through Decky's installer; `auto` is the default. Fetches the ZIP URL and checksum and opens the on-device confirmation prompt. See the self-update section below. |
| `logs.sh reasons\|hijacks\|gameactions\|launches\|tail\|sync\|audit` | canned queries plus deterministic local audit |
| `js/*.js` | parameterized probes: `nav`, `click_play`, `goback`, `state`, `check_quicklinks`, `fiber_walk`, RunGame tracer pair, cache-write counter pair, `terminate`; focus probes `gpfocus_dump` (read-only "what is selected now") and `focus_order` (active focusable inventory with rects) |
| `verify/run_all.sh [--no-launch] [--extended]` | the suite using a persisted semantic fixture manifest; extended adds bounded idle sampling |

Prefer `scripts/decky verify-change BASE --device` for change-aware routing. The
dispatcher requires `--allow-launch` before the real launch smoke and captures a
diagnostic bundle on behavioral failure. See [Agent Workflow](agent-workflow.md).
The controller-layout smoke populates Steam's in-memory controller configuration
cache while issuing bounded read queries, so it also requires explicit current
device approval even though it never persists a selection or launches a game.

For frontend-only changes, `scripts/decky verify-change --device` uses
`scripts/deck/deploy.sh`. Changes to the supplied `main.py` shim, `backend-rust/`,
or native package metadata instead build and deliver the complete ZIP. The
dispatcher checks installed version, frontend, backend, shim and manifest hashes.
If they do not match, it returns `DEFERRED` with the QAM ZIP-install step instead
of running smokes against an old backend. Install the delivered ZIP through
Decky Loader, then rerun the command. A manual package delivery is still available
through `scripts/decky package-push --build --push`.

Typical loop, after authorization for the current device:

```bash
./run.sh scripts/deck/deploy.sh
./run.sh scripts/deck/verify/run_all.sh --no-launch
```

The non-launch suite includes controller queries that populate Steam's
in-memory cache. When the change also requires a launch check, obtain separate
authorization for the exact fixture and run `smoke_launch.sh <appid>`.
`run_all.sh` without `--no-launch` launches only when `MATCHED_APPID` is
explicitly supplied; an automatically selected fixture is render-only.

## Which checks a change must run

| Change touches | Required checks |
| --- | --- |
| `BIsModOrShortcut` afterPatch, bypassCounter, route shield (`metadataPatch.ts`, `core.ts` shield fns) | `smoke_launch.sh` (Play inside the shield window must launch with a 64-bit gameid) AND `smoke_quicklinks.sh` (the spoof must keep rendering the rich page) |
| Route render patches, `applyMetadata`, activity refresh (`routerPatches.ts`) | `smoke_rerender.sh` (0 plugin cache writes on same-app subsection round-trips; Steam's own background writes for other apps are listed, not failed) + a manual subsection→B focus check with a controller |
| Quick-links suppression / section hooks | `smoke_quicklinks.sh` both directions |
| Store controller input workaround (`src/storeInput.ts`, backend Store hook, `backend-rust/src/store_input.js`) | the Store controller input checks below |
| Anything else in `src/steam/` | `run_all.sh` — the suite is cheap; run all of it |

A manual physical-controller Play press remains the final say for launch
behavior — the smoke test dispatches synthetic pointer events, which has
matched real behavior so far but is not identical input.

### Steam Store controller input

Steam's own Store page can stop responding to controller buttons even without
Decky Metadata. The workaround is always on while the plugin is active,
independent of the Store info row, HLTB, ProtonDB and every other setting.
Its dispatcher runs only in `https://store.steampowered.com` top-level
documents. Other Steam pages must resume promptly and must never be reloaded.
An installed dispatcher belongs to its Store document: stopping the plugin
removes future hooks but leaves current input and other native messages working.

No game launch is needed. Never save, submit, purchase, or post anything; review
and search edits below are throwaway drafts and must be cleared before finishing.

1. **Cold new target.** After a plugin load, open a Store page that did not
   exist before. Confirm the hook is installed before the page's own scripts
   (`window.__deckyMetadataStoreInput`, `version: 1`) and that D-pad, left
   stick, A, B, and L1/R1 all work with no reload.
2. **Existing target, no edits.** Open an unpatched Store page with no focused
   or nonempty editable control, then enable the plugin. Confirm at most one
   refresh and working input. Reload the plugin again: the repaired document
   must keep working without another refresh or duplicate dispatcher.
3. **Dirty page preserved.** Before enabling the plugin, enter throwaway review
   or search text, blur the field, and change another control. Confirm enabling
   does not clear text or reload the page. A controlled field whose current and
   default values match must still be protected. The unpatched document gets
   the repair only after a full reload when editing is finished. Also reload
   the plugin on an already-repaired page with a draft: both text and input must
   survive. Repeat with a contenteditable field.
4. **Same and new targets, no duplicates.** Run 1–3 in a page target that
   existed before the plugin load and in one opened afterwards. After a
   same-target reload and after navigating away and back, confirm one hook per
   target and single-step D-pad movement (no double input).
5. **A/D-pad before, on, after.** Record failure on a fresh document with the
   plugin stopped, then working input with the plugin active. Stop the plugin:
   input must continue on the current repaired document. Fully reload the Store
   document and confirm the native failure returns with no namespace.
6. **Both clients.** Repeat the above on Steam Beta and Stable. The workaround
   must restore input on both.
7. **Unload and hot reload.** Stop and re-enable the plugin while a repaired
   Store page has a draft. Keep both native subscribers functional, including
   controller, checkout and pinned-view messages; do not replay or replace live
   callbacks. No page may stay paused. A full document reload with the plugin
   stopped must clear the namespace; re-enabling must install only one dispatcher.
8. **Non-Store unaffected.** Check Home, Library, a game page, the QAM and
   Settings. No visible delay, reload or input change is allowed.
9. **Debug disconnect.** Detach the CDP/debugger session while a Store page is
   loading and while it is idle. Confirm the page never stays paused, input
   works, and a failed or cancelled start leaves no waiting target; reconnect
   and confirm the next Store page is patched again.

Evidence: the page URL, client channel, and focused-control dumps or screenshots
before and after, under `$TMPDIR/Decky-Metadata`. Never record real review or
search content; use task-owned throwaway text and report preservation as a boolean.

### Per-game metadata files

The backend keeps each metadata record in
`settings/Decky-Metadata/metadata/<game id>.json` (non-decimal keys use `~` plus
UTF-8 hex). `decky_metadata.json` keeps every other field and the
`"metadata_layout": "files-v1"` key. A settings file without that key is the
single-file layout: the backend converts it on load, replacing the `metadata`
folder. `record_update_install_requested` writes the single-file layout back so
an older version reads it; later writes keep that file complete until the next
load converts it back. Tools read either layout as one document with
`ssh steamdeck "python3 - <settings dir>" < scripts/deck/read_store.py`.
Record files edited in place without a rename do not change the folder's
modification time, so a running backend does not reload them.

### Date-only release dates

This change needs a full-plugin ZIP because storage and RPCs use calendar-date
strings. Before installation, capture a protected settings backup with
`scripts/decky capture --include-settings`. Compare every existing timestamp's
browser-local day with the backend-local day. Install only after those days agree.
The first load must change only release-date fields and the root
`release_date_format` marker; preserve unknown keys and record timestamps.
Old dates that already showed the wrong day are preserved, not repaired.

Steam's native date formatter uses the running browser's local timezone. A
successful `SteamClient.Settings.SetTimeZone` can change Steam and the OS while
that browser timezone stays unchanged. Read both `GetTimeZone()` and
`Intl.DateTimeFormat().resolvedOptions().timeZone`. Select supported system IDs
from `GetAvailableTimeZones()`; arbitrary IANA names need not be accepted by Steam.
To exercise a running browser timezone change without restarting Steam, use one
owned SharedJSContext CDP session for `Emulation.setTimezoneOverride`, clear its
override before changing it, then clear and detach it during cleanup. Do not set
competing overrides on Main and SharedJSContext targets in the same renderer.
Report this as browser emulation, not proof of a Steam restart.

Save dates through actual editor keyboard events. Confirm React's committed input
value before activating Save; a utility-world DOM value alone is not proof that
React received the edit. Cover both DST transition dates, a valid future date,
explicit clear, and incomplete/rollover input. Check the stored string, numeric
getter, both native date fields, and visible Game Info label after each change.

Field writes plus a Metadata revision do not repaint the mounted native date.
Changed date fields queue an update of the exact native date owner through
`forceUpdate`, located by native description classes and its confirmed
`props.overview.appid`. The microtask runs after any current render and ignores
an expired plugin lifetime. Initial metadata bootstrap also refreshes the mounted
owner once: after reload, numeric fields can already be current while its label
still reflects an earlier empty date. Never wrap the owner's lazy MobX render or
traverse store instances. Prove the same date node stays mounted, then check
route re-entry and plugin unload/reload.
Confirm normal Steam games and shortcuts without saved metadata retain their
native numeric dates. Restore the original timezone, fixture date and timestamp,
Home focus, and owned probes; leave the approved date-only migration in place.

### Mini achievements

This feature turns Steam's own hidden mini achievements row back on for the game
details page and changes a backend preference. Install a full-plugin ZIP before
checking it; a frontend-only deployment cannot add the settings RPCs. Record
both plugins' original settings and Loader enabled states before changing them.
Disable **Decky UI Restored** in Decky Loader before testing Metadata's row;
leave the peer's feature settings unchanged. Steam's November 2026 client stops
the Gaming Mode game page from passing the callback Steam's row needs, so
Metadata supplies that callback and Steam's own component renders. Metadata
draws no row of its own.

1. Use a Steam game with recorded achievement progress. With Decky UI Restored
   disabled and Metadata's toggle off, confirm the Play Time stat row has no
   achievement row.
2. Open **Settings > Mini achievements**. Confirm the new preference starts
   off and conflict notices are readable. Enable it, then press B to return to
   the game page, which Steam kept mounted. Confirm the row appears beside Play Time. Inspect the game page DOM:
   the row has Steam's `MiniAchievements` class, and no node with the class
   `decky-metadata-mini-achievements` exists.
   Confirm its `unlocked / total` equals Steam's own achievements page for the
   same game.
3. Select the row with touch and with the mouse or trackpad. Confirm it opens
   the game's My Achievements page, then return with B. Press the D-pad through
   the stat row and confirm focus skips the row, as it does for Steam's own row.
4. Return Home, then open the game later. Confirm the row returns with the same
   counts. Visit another Steam game with achievements and return; the counts
   must follow the game. Check a game with no achievements and an unmatched
   shortcut (no row), and a matched shortcut (no row; matching adds no
   achievement mapping). Metadata gives shortcuts the callback too, so a
   shortcut shows Steam's row only when Steam's achievement queries return
   data for it, for example from Emuchievements. Without that plugin, check
   this by putting achievement data for the shortcut into Steam's
   `["achievements", appid, …]` query cache through CDP, then remove it.
5. Disable and re-enable on a mounted page. Check that disabling removes the
   row at once with no reload, that enabling does not duplicate it, and that
   the saved preference remains after reloading Settings. Open a game whose
   stats row is full, for example **Install** with **Space Required** or an
   update status, and confirm Steam keeps the wrapped second line hidden.
   Enable Decky UI Restored in Loader and verify Metadata hides the row, returns
   the page to Steam's normal display, preserves its saved choice, and shows the
   named conflict.
   Metadata must remain paused even when the peer's mini-achievements setting
   is off, because detection is plugin-level. Disable or remove the peer and
   verify Metadata resumes. While paused, turn Metadata's switch off and verify
   it cannot be re-enabled until the peer is disabled, and does not resume after
   the peer is disabled. Hiding or freezing the peer must not clear the guard.
6. Reload with the preference on and off. Check the corresponding display, then
   unload Metadata and confirm Steam's row disappears. Visit matched and
   unmatched shortcuts to check that their existing metadata, links, and
   controller behavior are unchanged; this feature adds no achievement mapping.
7. Run the applicable quick-link/re-render suite from the table above. Restore
   the original preferences and Loader enabled states. If both plugins are
   enabled, Metadata must stay paused regardless of the peer's feature settings.

The supported configuration has one active display owner. Metadata's
plugin-level guard prevents the row from appearing alongside enabled
Decky UI Restored.

### HLTB backgrounds and blur

Use a game with cached HLTB times. Back up the installed plugin and settings
before testing, and restore them after the checks.

1. In **Settings > Game trailers**, temporarily turn off **Detail view trailers**
   for a stable, real header image. Opening Settings can replace the video
   element, so freezing one video does not keep the same frame across changes.
2. Start with the native Play bar unblurred (**Transparent** in Clean Gameview).
   In **"Clean" Default**, select **None** and compare the rendered tint of both
   bars. Then test **Blur** and **Match Play bar** in **Settings > HLTB times**,
   capturing each state with `cdp.py screenshot`. Check the HLTB surface and
   its underlay against the native Play section and its root: background and
   opacity must match.
   HLTB never writes the native section's inline styles, and its bounds stay
   the same except in one case: in **"Clean" Default** with a blurred Play bar
   (Clean Gameview **Blur**), a blur selection other than **None**, and
   **Push Play button down** off, HLTB's own stylesheet extends the Play
   section's box up behind the times, so one blur covers both rows. The HLTB
   row then draws no surface, the Play content stays in place, and removing the
   row removes the rule. Confirm on Brotato that the border between the rows
   shows no seam.
3. Compare screenshots of the same header image. **Blur** must diffuse detail
   behind HLTB; a tint change or computed `backdrop-filter` alone is not proof.
   Keep Steam's 3D rendering context through both HLTB wrappers: flattening an
   intermediate wrapper can silently stop the filter from sampling the header.
4. Check all four HLTB layouts. The times must stay visible. With **Push Play
   button down** off (the default), Play must stay in place. For **Default** and
   **"Clean" Default** with it on, the times must sit below the header image in
   their own row and Play must move down by at most the row's height, only as
   far as needed for the Play button to end a few pixels above the footer bar.
   With plenty of room it moves by the full row; with less room it moves less;
   with no room the times stay on the header image and Play does not move. With
   a theme that changes the footer (Clean Gameview's footer options, Art Hero's
   **No Footer**), make the footer shorter or hidden and confirm the push grows
   back, then make it taller and confirm the push shrinks. Turn **Keep Play
   above the footer** off and confirm Play moves by the full row again, even
   when that would put it behind the footer. Then confirm on the controller
   that D-pad down from the times reaches the Play button. Both push-down
   toggles are hidden for the two **"Clean"** styles.
5. Make a save status bar sit at the bottom of the header image: a Steam Cloud
   row, or the SDH-Ludusavi **Status** row. With **Push Play button down** on,
   the times must overlay the bottom of the header image and Play must stay in
   place. The trailer or artwork must still reach the bottom of the status bar,
   with no seam above it.
6. Show the status bar after the page has loaded, for example by toggling the
   SDH-Ludusavi **Status** row. The layout must switch once to the overlay and
   must not flicker. Hide the bar again and confirm that the times return to
   their own row and Play moves down. Restore the original trailer preference
   and all other test changes.

The frontend surface regression covers preference, theme-update and cleanup
behavior without writing native styles. It does not replace these rendering
checks on the Deck.

### Library cover artwork lookup

Artwork resolution must keep native shortcut identity even while the matched
Game Info route uses Metadata's rich-page identity. Preserve Steam's candidate
order and any explicit `rgSources`; a missing JPG followed by a valid PNG is
normal fallback behavior, not a reason to replace or hide artwork.

1. With Metadata disabled, load a matched shortcut's custom PNG cover in the
   Library. Enable Metadata while that same cover remains mounted. Do not clear
   the cache or reload Steam first: those actions remove the locked native
   resolver binding that this check must exercise.
2. Quickly open the game and return to the Library at normal speed. Repeat with
   bounded CPU/animation slowdown if needed. Confirm the working PNG stays
   visible and the artwork candidate list does not change just because the
   route enters Game Info. A 404 alone is insufficient evidence of a regression;
   inspect whether the failed image is actually visible.
3. Reload Metadata with covers mounted, then repeat the transition. Check a
   second shortcut and an ordinary Steam game. Preserve card focus, native image
   refs, custom artwork, and the description, release date and links in Game Info.
4. Disable/unload Metadata and confirm native lookup behavior is restored.
   Re-enable it and repeat the already-mounted check. Native props updates must
   still reach the current app; neither a retired guard nor stale props may
   survive teardown.

Use the normal Loader lifecycle for these comparisons. Restore the original
plugin states, route and debugger speed, and remove any owned probes. No game
launch or artwork replacement is needed for this check.

### Game-page artwork and trailer geometry

The trailer backdrop calculates CSS height from the target's `offsetHeight` plus
the status band's `offsetHeight`, after subtracting any early CSS reservation.
The `--sdh-status-band-reserved` flag and Clean Gameview image-height variable
identify that reservation. Steam scales the entering page, so
`getBoundingClientRect().height / offsetHeight` is used only to translate the
original artwork edge into viewport coordinates for hit-testing. Rescans retain
the original layout height; a change in page scale must not shrink the target,
add another band, or briefly restore its shorter height. Layout-row discovery
does not depend on hit-testing. Cover from an element on the same page preserves
valid layout space without claiming a paintable backdrop. Steam's outgoing page
covers the entering one, and the entering page fades in from opacity 0, so
neither blocks the band: page mutations size the art during the first second of
entry, before the queued scan, and an ancestor that also holds the art does not
hide the row by opacity. A native-window shared reservation record
saves the first genuine inline variable value and restores it only for its current
owner. Trailer disable or final playback/lookup failure releases that ownership.
Animated route exit retains it until the header disconnects.

After a trailer-runtime sizing change, open a Steam game with a visible Cloud
row from Library Home and record the actual hero and trailer-container layout
heights from the first visible frame through trailer attachment. Repeat the
selection after the game details have loaded. Check the default scroll position
on the physical screen: artwork or video must reach the status band's bottom,
and the Play controls and band must stay in place. With SDH-Ludusavi Status and
Clean Gameview enabled, the reserved artwork height must stay the same before
and after trailer attachment. Also check that hiding the band or leaving the
page restores the original inline height.

Turn SDH-Ludusavi Status off and on without changing its color choices, then repeat
entry, trailer attachment, and exit for both a Steam Cloud page and an eligible
non-Steam Ludusavi page. Capture only the native header image, not Library Home's
separate carousel image. The first visible header frame must have the same layout
height as the frame after trailer attachment; the last connected exit frame must
not recrop. Restore all theme choices and retain the user's trailer-audio setting.

Repeat with a taller themed row, a compact relocated indicator, and a row hidden by
display, visibility, or opacity. Only an aligned, full-width, in-flow native or
Ludusavi status band may extend the trailer; use its measured layout height rather
than a 30-pixel assumption. Shrinking or hiding the band must restore the correct
height without cumulative growth. Keep the same video element playing and confirm
that its object fit and position do not change.

### Compatibility defaults and Follow Valve

This check changes real plugin settings and may change real shortcut status.
Get explicit approval for the current Deck and disposable fixtures before any
deploy, package push, Settings changes, metadata removal, or shortcut creation.
Capture the native baseline first and restore every fixture and the original
global setting at the end. Use a full package because this feature changes both
the frontend and backend:

```bash
./run.sh scripts/decky doctor --deck
./run.sh scripts/deck/logs.sh audit --json
./run.sh scripts/decky capture
./run.sh scripts/decky package-push --build --push
# Install /home/deck/Downloads/Decky-Metadata.zip with Decky Settings -> Developer -> Install Plugin from ZIP File.
```

Prepare five disposable fixtures: a Steam-ID record with a known Valve
category, an IGN-sourced record with a Steam ID if available, a saved manual or
provider record without a Steam ID, a native shortcut with no metadata record,
and one ordinary Steam game. Record their original packed category and visible
Home/grid/Game Info state. Then, using the real Settings page and editor controls:

1. In **Settings > Compatibility status**, set global **Verified**. Confirm
   matched, unmatched, and no-record shortcuts show Verified; confirm the
   ordinary Steam game and its compatibility filter membership do not change.
2. Set a matched fixture to **Follow Valve** and confirm it shows its Valve
   category while another shortcut stays Verified. Test unavailable data and
   Valve Unknown; both must use native no-badge/original behavior as applicable.
3. Set one fixed per-game status and confirm changing the global setting only
   changes inheriting shortcuts. Return to Automatic and confirm an unmatched
   inheriting shortcut returns to its captured native baseline.
4. Keep a matched shortcut on **Game Info** with Automatic/Playable. Open
   **Settings > Compatibility status** from the QAM gear (this leaves Game
   Info), set global **Verified**, then press B. Game Info must show Verified
   with rich content and links, and other eligible shortcuts and their native
   filter membership must update. Repeat back to Automatic. Repeat several
   changes in one Settings visit and verify only the latest result applies.
   Navigate from game A to game B, replace/delete only a disposable pending
   fixture, and confirm no state leaks or recreation occur. The held-update
   rules (S33, S34, S46) need a change that reaches an active Game Info without
   leaving it; test them with a plugin reload that loads a new saved default.
5. Verify a shortcut that appears after bootstrap inherits the current default
   once its real native overview exists. Clear only disposable metadata and
   confirm its Activity cleanup and inherited status.
6. With already-mounted Home and grid cards visible, capture Home, grid, and
   Game Info before and after each transition. Check Steam's actual
   compatibility filter or collection membership, not only packed fields.
7. Reload through committed tooling while Game Info has a held update. Confirm
   it remains responsive, keeps links, and applies the current policy only
   after exit. Capture a controlled real unload that clears held work and
   restores baselines. Drive Settings and editor order with
   `scripts/deck/cdp.py input`, `scripts/deck/js/gpfocus_dump.js`, and
   `scripts/deck/js/focus_order.js`.
8. With a numeric global default active, use **Apply default to** in
   **Settings > Compatibility status**. Verify all four choices in order and
   the complete selected label. Check Steam-matched, saved-no-ID,
   saved-metadata, and all-shortcuts membership in both directions through
   Steam's compatibility filter or collection, not only packed fields. An IGN
   record with a valid ID belongs to the Steam scope. A manual record without
   an ID belongs to the no-ID scope. A no-record shortcut belongs only to all
   shortcuts. Change a disposable record's ID, remove its record, and confirm
   it moves to the correct fallback. A scope change made in Settings leaves Game
   Info first; for the held-update rule (S46), reload the plugin with a new saved
   scope while Game Info is active and confirm that view holds its value until
   it exits. Use the controller to select and cancel the selector. Set the
   default to Automatic and confirm the selector is unavailable but keeps its
   value through reload. Restore the captured scope and fixtures.

Store screenshots and diagnostics below `$TMPDIR/Decky-Metadata`. Run
`scripts/deck/verify/run_all.sh --no-launch`; run its launch fixture only with
separate current approval. Restore the original setting, records, shortcuts,
and debugger tunnel before recording results.

### Per-game shortcut-name rename and restore

`smoke_shortcut_name.sh` is an explicit, persistent-but-reverted editor smoke.
It uses the visible **Use Steam name** and **Restore original name** controls;
it does not use `SetShortcutName` as the normal test path. It captures the
native name and `sort_as`, confirms the renamed value after a SteamUI reload,
then confirms the exact original value and `sort_as` again after a second
reload. A trap restores the captured native name through Steam's API if an
assertion after arming cleanup fails, verifies the exact original name and
`sort_as`, and reports an explicit cleanup failure if it cannot restore them.
The command stores only app IDs,
booleans, timestamps, and SHA-256 name hashes below `$TMPDIR/Decky-Metadata`.

This smoke changes one real shortcut briefly. Get explicit approval for the
current device and fixture before running it. Do not add it to `run_all.sh`.
First install the complete local ZIP through Decky Loader's **Install Plugin
from ZIP File** UI, then run the known listed fixture with a separate tunnel:

```bash
DECKY_DECK_HOST=steamdeck CDP_PORT=18083 \
  scripts/deck/verify/smoke_shortcut_name.sh \
  2312439508 "Assassin's Creed: Director's Cut Edition"

DECKY_DECK_HOST=steamdeck-legos CDP_PORT=18082 \
  scripts/deck/verify/smoke_shortcut_name.sh \
  2312439508 "Assassin's Creed: Director's Cut Edition"
```

The script fails before mutation unless the app ID is a native shortcut, no
game reports as running, the plugin RPC reports explicit-ID eligibility, the
saved state is initially unmanaged, and the expected Steam name is non-empty
and different. Before each editor and confirmation-modal click, it polls for
up to five seconds. A known unavailable condition reports its specific reason;
an unfinished metadata or modal render reports that it is still loading. The
repository fixture tests run the same smoke command with
bounded fake-CDP transport responses. They cover argument parsing, an equal current/target
preflight, unavailable and delayed editor/modal controls, delayed native observation, and a failed
cleanup request. The emergency cleanup helper calls Steam through its Apps
receiver and preserves the exact captured name, including edge whitespace; no
fixed-error mode is accepted as smoke evidence. After a successful
live run, capture the editor under `$TMPDIR/Decky-Metadata/` and use
`gpfocus_dump.js`, `focus_order.js`, and D-pad input to check initial focus,
visual order, modal cancellation, and focus return to the launching control.

### Library Home artwork identity

For a matched non-Steam shortcut with SteamGridDB artwork, first open Library
Home yourself and confirm the artwork is already present. Do not use this
smoke to navigate, select an item, or reapply artwork. With explicit approval
for the current device, capture a redacted pre-deploy file baseline, deploy the
corrected bundle, then run the identity smoke:

```bash
DECKY_DECK_HOST=steamdeck CDP_PORT=18085 \
  scripts/deck/verify/smoke_artwork_identity.sh --capture-artwork-files \
  2155012430 \
  "$TMPDIR/Decky-Metadata/steamgriddb-artwork-compatibility/before-artwork-files.json"

DECKY_DECK_HOST=steamdeck CDP_PORT=18085 scripts/deck/deploy.sh

DECKY_DECK_HOST=steamdeck CDP_PORT=18085 \
  scripts/deck/verify/smoke_artwork_identity.sh \
  2155012430 55150 library-home true \
  "$TMPDIR/Decky-Metadata/steamgriddb-artwork-compatibility/before-artwork-files.json" \
  "$TMPDIR/Decky-Metadata/steamgriddb-artwork-compatibility/after-library-home" \
  "$SIDEBAR_LABEL_HASH"

DECKY_DECK_HOST=steamdeck CDP_PORT=18085 \
  scripts/deck/screenshot.sh \
  "$TMPDIR/Decky-Metadata/steamgriddb-artwork-compatibility/after-library-home/sidebar-icon.png"

DECKY_DECK_HOST=steamdeck CDP_PORT=18085 scripts/deck/tunnel.sh down
DECKY_DECK_HOST=steamdeck CDP_PORT=18085 scripts/deck/tunnel.sh status
```

Set `SIDEBAR_LABEL_HASH` to the eight-character lowercase FNV-1a hash of the
affected sidebar row label before running the smoke. Calculate it locally and
do not put the label itself in a command log or evidence directory. The
automated smoke is an identity-and-file evidence check. It requires the
requested shortcut overview and matched-app alias, native shortcut identity on
Library Home, the exact pre/post count and SHA-256 multiset of the shortcut's
existing custom-art files, and valid redacted candidate count/hash shapes.
Candidate URL counts can be zero on a valid fixture. The two redacted manifest
files contain only the shortcut app ID, count, and sorted SHA-256 values, never
paths. The smoke rejects equal shortcut and matched app IDs before it opens a
tunnel or calls CDP.

The bounded direct icon API poll is diagnostic evidence, not the visual
oracle. `iconRequestError` fails the smoke. An error-free unresolved result
(`iconResolved=false`, no value hash) is recorded but does not fail it, because
the API can remain null while Steam renders the real Library Home sidebar icon.
For `library-home`, the smoke also reads the separate Desktop `Steam` page. It
requires the exact current Home entry, exactly one shortcut row matching the
caller-supplied label hash, and a complete positive-size image classified as
data or custom. This Desktop result is the route authority only when
SharedJSContext has no route (`other`); a conflicting SharedJS detail route
fails. Both saved payloads contain only booleans, counts, dimensions, app IDs,
and short hashes. The required user-visible check remains a human confirmation
in Steam Deck Desktop Mode Library Home that the affected shortcut icon is
visible with Decky Metadata enabled.

It never writes or reapplies artwork, changes a plugin setting, navigates,
selects an item, dispatches input, or launches a game. Steam can populate its
in-memory icon-data cache during fixed 250 ms polls for up to 15 seconds; this
is the only expected Steam state change. Inspect the Library Home sidebar and the
Capsule, Wide Capsule, Hero, Logo, logo position, and square-capsule
presentation visually after the smoke. Close and verify the dedicated tunnel
after capturing the screenshot.

## Controller chooser tab persistence

The standalone controller chooser smoke proves the Show All requery without
selecting, previewing, applying, exporting, or saving a layout. It first proves
that the chooser's active store app ID is the requested matched shortcut, then
sets only the in-memory controller-type filter while it issues the same bounded
direct input query as the chooser. The filter remains false through the
post-query DOM snapshot; cleanup restores it and the tab that was active before
the smoke, even after a failure. It does populate Steam's temporary controller
configuration cache, so obtain explicit approval for the **current** device and
start on the current matched shortcut's controller chooser route.

For the verified Space Marine fixtures, deploy first and use separate CDP ports:

```bash
DECKY_DECK_HOST=steamdeck-legos CDP_PORT=18082 scripts/deck/deploy.sh
DECKY_DECK_HOST=steamdeck-legos CDP_PORT=18082 \
  scripts/deck/verify/smoke_controller_tab_persistence.sh \
  3213262460 55150 102 "$TMPDIR/Decky-Metadata/controller-layout-tab-preservation/legos.json"

DECKY_DECK_HOST=steamdeck CDP_PORT=18083 scripts/deck/deploy.sh
DECKY_DECK_HOST=steamdeck CDP_PORT=18083 \
  scripts/deck/verify/smoke_controller_tab_persistence.sh \
  2155012430 55150 4 "$TMPDIR/Decky-Metadata/controller-layout-tab-preservation/steamdeck.json"
```

It fails when Community is not selected before and after the direct query, the
chooser signature changes, Community rows are empty, the getter and rendered
counts disagree, the observed controller type does not equal the required
positional argument (`102` for Legion Go S, `4` for Steam Deck), or the original
tab cannot be restored. The query phase accepts either replacement of Steam's
displayed cache entry or a detected in-place observable mutation; Steam currently
uses the latter on both verified hosts. For type `102`, it also requires every
pre-query hash to remain present after the query. Type `4` reports its native
hashes but does not assume that its differently filtered result set is monotonic.
The Big Picture phases require the chooser tab/list state to settle before each
snapshot. The JSON evidence contains only app IDs, controller index/type, filter
booleans, selected tab labels/IDs, counts, elapsed time, and hashed identities.
It is intentionally not part of `run_all.sh`: semantic fixtures do not establish
the required live route and tab. Close the dedicated tunnels after capture.

## Controller navigation & initial focus

QAM/panel and editor changes have a hard gate the static tests cannot prove:
the intended control is selected on a fresh entry, and D-pad order matches the
visual order. The `reorganize-qam-panels` `preferredFocus` → `BTakeFocus` fix
lived and died here. Drive it deterministically with the committed tooling
instead of hand-rolling a key-dispatch script each time:

```bash
scripts/deck/deploy.sh                                   # push the change, hard reload
# open the plugin fresh (physical controller or js/nav.js), then:
T="Steam Big Picture Mode"
scripts/deck/cdp.py eval "$T" @scripts/deck/js/gpfocus_dump.js   # is the intended control selected on entry?
scripts/deck/cdp.py input "$T" down                              # one D-pad step
scripts/deck/cdp.py eval "$T" @scripts/deck/js/gpfocus_dump.js   # did focus move to the next control?
# repeat down/dump to walk the whole panel in order; `enter` activates; `escape` (B) backs out of a modal
scripts/deck/cdp.py input "$T" enter                             # activate the focused control
scripts/deck/cdp.py input "$T" escape                            # dismiss a modal / back out
```

- `gpfocus_dump.js` is the **order oracle**: dispatching a real `down` and
  re-reading `gpfocus` reflects Steam's actual gamepad nav tree. Confirm initial
  focus by dumping immediately after entry, before any input.
- `focus_order.js` is a **static inventory** (labels + rects + scroll margins of
  every focusable in a subtree). Use it to catch clipped/overlapping/off-screen
  controls and to audit labels — not to assert nav order (DOM order ≠ gamepad
  order).
- For modal focus return, open the modal, `escape` it, then `gpfocus_dump.js`
  and confirm focus landed back on the launching control rather than being
  trapped in the (now closed) modal.

`preferredFocus` is only a hint; when it does not select on-device, use a native
mechanism (match the wrapper in `getGamepadNavigationTrees()` and call
`BTakeFocus()`), never a timer-driven raw DOM `.focus()`.

## Self-update: verifying / driving updates on-device

The self-update panel treats `X.Y.Z+<hash>` as a **local** build. A local build
may hand off to a canonical stable release with the same or a newer base version,
but it cannot install a development prerelease. This protects an active
development build from automatic prerelease replacement while giving the device
a direct path back to a published stable release.

To verify the same-base stable handoff:

```bash
# 1. Install a local package whose base matches a published stable release.
./run.sh scripts/decky package-push --build --push

# 2. Install /home/deck/Downloads/Decky-Metadata.zip through:
#    Decky Settings -> Developer -> Install Plugin from ZIP File -> Browse
# 3. Open Decky Metadata and select Check now.
# 4. Confirm "Move to Stable vX.Y.Z", approve Decky's update prompt, then capture.
./run.sh scripts/decky capture
```

The capture must report the installed canonical `X.Y.Z` version without
`+<hash>`. A lower stable release is not offered. A development candidate remains
manual-only while the local build is installed.

To verify a published development-prerelease update, first put the Deck on a real
release build:

```bash
# 1. Resolve the latest published stable release, then use Decky's installer.
#    This opens an on-device confirmation prompt; it is not a read-only check.
stable_tag="$(gh release view --repo beallio/Decky-Metadata --json tagName --jq .tagName)" &&
  ./run.sh scripts/deck/install_release.sh "$stable_tag" auto

# 2. In the panel, enable "Receive development releases", then Check now. A newer
#    dev prerelease (higher base, or same base + different -dev.g<sha>) is offered.
# 3. Install it and watch the handoff end to end:
scripts/deck/logs.sh tail 200 | grep -iE 'decky:update|handoff|pending|reconcil'
```

A successful cycle logs: `revalidate_success` → `Pending install saved` →
`handoff_start (installer_api=callable)` → `handoff_resolved status=success` →
(Decky uninstalls the old dir) → **`Startup reconciliation: Pending update
promoted`** → a follow-up check reports "already up to date". That promotion line
is the proof the restart + reconcile worked. A commit or merge on `dev`/`main`
may build and copy a local ZIP to Downloads through the configured hook; it
does not install that ZIP or replace the running release. Do not install the
copied local ZIP while testing the release updater.

**Why local builds use `+<hash>` and published dev builds use `-dev.g<sha>` (kept
distinct on purpose).** They are two deployment paths with different jobs, and the
version scheme is what keeps them honest:

- `+build` is semver **build metadata** — "built from this commit" — and is
  *ignored for precedence*. It correctly describes a working-copy build that may
  not correspond to anything published. The in-plugin updater blocks
  development-channel installation from a local build, but permits an explicit
  handoff to a canonical stable release of the same base version. This does not
  prevent a separately authorized manual ZIP installation.
- `-dev.g<sha>` is a semver **pre-release identifier** — it *does* affect
  precedence and announces "this is a distributable pre-release." That is only
  true of builds published through CI (`dev-release.yml`).

Do not stamp local builds as `-dev.g<sha>`. That would remove the local-build
marker and let CI's build of another commit replace the build under test. Use a
published release for development-prerelease testing, and use the stable handoff
to leave a local build.

## Performance checks

Compare a baseline ZIP and a candidate ZIP on the same device. `deploy.sh` copies
only the frontend, so install each complete ZIP through Decky Loader and check
with `scripts/decky status --deck` that the installed frontend, backend, shim
and manifest hashes match that ZIP before each run.

- `cdp.py eval SharedJSContext @scripts/deck/js/perf_gameview.js --var MODE=gameview --var APPID=<appid>` —
  opens the game page and reports, from the navigation call, when the native
  details container, the HLTB row, the ProtonDB game-page button and the Play
  section appear (`afterInnerContainerMs`), long tasks over 50 ms, and Loader
  HTTP proxy requests (`fetchNoCors`) in a 3 s window (`--var WINDOW_MS=` to change).
- `cdp.py eval SharedJSContext @scripts/deck/js/perf_gameview.js --var MODE=rpc` —
  times `get_metadata` ×1,000, `get_all_metadata` ×200 and `get_provider_cache`
  (`--var RPC_REPEAT=`), and reports the saved cache sizes.
- `scripts/deck/perf/seed_provider_cache.py --entries 5000 [--expired] --output provider_cache.json` —
  writes a valid synthetic cache. Stop the Loader, copy it to the plugin
  settings directory (`/home/deck/homebrew/settings/Decky-Metadata/`), then
  start the Loader. Back up the real file first and restore it afterwards.

Run five measured runs per build after one warm-up run. Keep raw output under
`$(./run.sh python3 scripts/deck/temp_paths.py root)/perf/`, not in the repository.

## Debugging beyond the suite

- `cdp.py eval SharedJSContext @scripts/deck/js/state.js` — device state.
- `cdp.py eval "Steam Big Picture Mode" @scripts/deck/js/fiber_walk.js --var TEXT="Store Page"` —
  component chain above any text node; `wrapped: true` marks our suppression wrapper.
- `logs.sh hijacks` — render-shield decisions that overrode in-call truth
  (`bypassCounterBefore='-1'`); any hit is the launch-killer signature.
- `logs.sh gameactions <appid>` — a launch that reaches `CreatingProcess` →
  `Completed` succeeded; `DownloadingDepots` on a shortcut, or no GameAction at
  all, means Steam was handed a bare appid.

## Hazards (learned the hard way)

- **Never enumerate MobX store instances (overview/details/appStore) inside a
  render-phase tree walk.** Observer renders subscribe to every key touched;
  the renderer wedges. Walk only React elements/arrays (`reactTreeWalk.ts`).
  If the UI freezes: `ssh steamdeck 'steam -shutdown'` — Gaming Mode restarts
  Steam automatically (~1 min); the on-disk bundle is untouched.
- **Element `type` swaps need cached wrapper identity** — a fresh wrapper per
  render remounts the subtree every render (focus loss, state reset).
- **Clicking text-matched elements**: ancestors share the button's text;
  `click_play.js` picks the innermost focusable for this reason. Don't write
  ad-hoc clickers.
- Webpack module exports are getter-only and non-configurable — patch class
  prototypes (writable) or swap element `type` in a reachable render output;
  never try to reassign a module export.
