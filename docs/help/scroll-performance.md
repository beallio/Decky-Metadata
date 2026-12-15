# Library scrolling performance on SteamOS

This guide records what drives scrolling hitching in Steam Gaming Mode's Library grid and collects the SteamOS, CSS Loader, artwork, and badge options you can review or test on your Steam Deck.

## What live profiling on a Steam Deck showed

Profiling rapid D-pad scrolling on `/library/tab/AllApps` on a Steam Deck (CEF `SharedJSContext` + `Steam Big Picture Mode`) showed:

- **Memory is flat:** JS heap stayed around `61.1 → 61.7 MB` with zero memory leaks or GC spikes while scrolling.
- **CPU is mostly SteamUI itself:** ~85–90% of JavaScript CPU time during scrolling comes from Valve's own bundles — React grid virtualization and asset lookup (`libraries~*.js`, `getElementAssetText`) plus gamepad spatial-navigation focus geometry (`sp.js`, `focus`, `getBoundingClientRect`).
- **BigPicture hitching is dominated by style recalculation, compositing, and image decoding:** In a ~2.2 s scroll trace (51,371 DevTools events), BigPicture spent:
  - `267.9 ms` in GPU tasks and `173.4 ms` in frame commits
  - `228.9 ms` in `UpdateLayoutTree` (274 style recalculations across 3,182 elements, matching against ~25,100 loaded CSS rules)
  - `106.6 ms` in `Decode Image` + `84.9 ms` in `ImageDecodeTask` as virtualized rows entered view
  - `99.2 ms` in layerizing and `92.4 ms` in paint

Decky Metadata already minimizes its own overhead during scrolling by sharing one incremental `MutationObserver` across cover overlays (scanning newly added rows instead of the whole grid), avoiding empty DOM hosts for unresolved ProtonDB ratings or unfinished games, isolating badges with CSS containment (`contain`), and delaying focus-only badge fades by `120 ms` so rapidly scrolled-past tiles never start opacity animations.

---

## Steam UI & SteamOS options to review

The options below are ordered from highest expected impact and lowest risk to more opinionated visual trade-offs.

### 1. Audit CSS Loader themes that run on every library tile

CSS Loader rules apply globally inside `Steam Big Picture Mode`. Three CSS patterns have an outsized cost while scrolling virtualized grids:

- **`:has()` selectors on game tiles** (for example, themes that dim uninstalled games by matching `.Panel[role="link"]:has(.DownloadArrow, ...) img`). `:has()` forces Chromium's invalidator to re-check ancestors and siblings whenever focus moves or virtualized rows mount/unmount.
- **Per-tile `filter:` effects** (such as `filter: grayscale(...)`, `filter: brightness(...)`, or `filter: saturate(...)` on every library tile). Every filtered tile requires an extra GPU pass during rasterization and focus changes.
- **Animated `filter: blur(...)` keyframes** (for example, large `blur(40vh)` slide animations).

**Review step:** Temporarily disable CSS Loader themes that dim uninstalled tiles, apply per-tile color filters, or animate blur, then scroll `All Games` to compare smoothness. If a theme is noticeably smoother when disabled, consider keeping it off or switching to a variant that uses `opacity` instead of `filter` / `:has()`.

### 2. Optional CSS Loader performance snippet for Steam's own tile blur & sheen

Steam's own `sp.css` places `backdrop-filter: blur(100px)` on dozens of cover footers and overlays at once (~53 active `backdrop-filter` elements in a typical Library view), and animates a focus sheen (`::after`) and 3D lift on every tile you cross.

If you want to test trimming Steam's built-in effects via a local CSS Loader snippet:

- **Disable tile footer `backdrop-filter: blur(100px)`:** removes the heaviest per-tile compositor pass when virtualized rows enter view.
- **Shorten or disable tile focus transitions:** eliminates per-frame `Animation` style invalidations while holding the D-pad across rows.

**Trade-offs to keep in mind:**
- Visual polish changes (solid or semi-transparent backgrounds instead of frosted blur on native Steam tile footers; snappier but less animated focus movement).
- Steam's hashed CSS class names (for example `_3VPnvw_CDKU-PQKK1pSDlN` or `WYgDg9NyCcMIVuMyZ_NBC`) can change across Steam client updates, so any custom snippet targeting hashed classes needs occasional maintenance.

### 3. Keep custom cover artwork close to Steam's native dimensions

Image decoding (`Decode Image` / `ImageDecodeTask`) was one of the largest single time sinks during fast scrolling because Steam's virtualized grid decodes covers on demand as rows appear.

- Prefer **static JPG or WebP** covers near Steam's native **`600×900`** capsule resolution (typically 40–150 KB each).
- Avoid **oversized PNGs** (e.g. 2000×3000+ multi-megabyte files) and **animated APNG/WebP covers** on large libraries, which decode slowly on the main/worker threads and increase GPU texture upload cost as rows scroll in.

### 4. Check SteamOS interface & power settings

- **GPU-accelerated web views:** In Steam **Settings → Interface**, verify **Enable GPU accelerated rendering in web views** is turned **on**. When disabled, CEF falls back to software rasterization and scrolling becomes visibly choppy.
- **Global TDP / GPU clock limits:** Gaming Mode's Steam UI shares the global (non-per-game) performance profile. If you cap TDP or GPU clock aggressively globally rather than using per-game profiles, CEF style recalculation, image decoding, and Gamescope compositing all run slower in the library.

### 5. Decky Metadata badge settings that reduce compositor cost

- **Style choice on large finished libraries:** **Corner medallion**, **Top banner**, **Corner sash**, and **Award ribbon tab** use no `backdrop-filter`. **Frosted pill** intentionally uses `backdrop-filter: blur(10px)` for frosted glass translucency — negligible for a handful of visible finished games, but worth switching away from if most visible tiles in a grid are marked finished.
- **Focus only mode:** Showing Finished or ProtonDB badges only on the focused cover keeps idle tiles cleaner and avoids drawing badges on every off-focus cover during scrolling (and with the `120 ms` focus-settle delay, fast scrolling skips badge fade-ins altogether).

---

## Why not patch SteamUI's JavaScript focus/virtualization loop?

Most of the remaining CPU time in `SharedJSContext` comes from Valve's minified React grid virtualization (`libraries~*.js`) and gamepad spatial focus solver (`sp.js`). Monkey-patching those internals from a plugin is fragile across Steam client updates and can break D-pad navigation or collection routing. Reducing per-tile DOM weight, CSS selector/filter complexity, and artwork decode size is the durable way to make Steam's own scroll loop run faster.
