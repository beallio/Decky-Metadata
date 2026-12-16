# Keep Library scrolling smooth on SteamOS

If scrolling through a large Library grid feels a little choppy on Steam Deck, most of the work is being done by Steam's own interface drawing game covers and blur effects as new rows appear. Decky Metadata is already built to stay lightweight while you scroll, and a few simple tweaks on your Deck can make scrolling noticeably smoother.

## 1. Check heavy CSS Loader themes

CSS Loader themes apply to every cover in your Library, so visual effects that look subtle on a single card can add up fast across dozens of games.

- **Themes that dim or recolor uninstalled games** or apply color filters (grayscale, brightness, saturation) to every cover make the Deck redraw each tile as you scroll.
- **Animated blur themes** (especially large moving background blurs) add extra GPU work on every row change.

**Quick test:** Temporarily turn off CSS Loader themes that recolor uninstalled covers or add animated blur, then scroll through **All Games**. If scrolling immediately feels smoother, keep those themes off or switch to simpler variants.

## 2. Keep custom cover artwork reasonably sized

Steam decodes cover images on the fly as you scroll down your library, so oversized images can cause brief hitches when new rows load in.

- Stick to **static JPG or WebP** covers close to Steam's native **600×900** size.
- Avoid huge multi-megabyte PNGs or **animated covers** across large libraries if smooth scrolling is a priority.

## 3. Check SteamOS interface and power settings

- **GPU-accelerated web views:** Open Steam **Settings → Interface** and make sure **Enable GPU accelerated rendering in web views** is turned **on**. When it is off, Steam draws its UI on the CPU instead of the GPU and scrolling gets choppy.
- **Global TDP / GPU limits:** Steam's Library uses your global (non-per-game) performance profile. If you have a low global TDP or GPU clock cap turned on, try raising it or using per-game profiles instead so the Steam menu stays snappy.

## 4. Lighter Decky Metadata badge options

If you have lots of visible badges on a large library:

- **Covers only on focus or hover:** Available under both **Settings → ProtonDB badges** and **Settings → Finished badges**. This keeps the grid clean and only shows badges on the game you currently have highlighted.
- **Badge style choice:** Under **Settings → Finished badges**, **Corner medallion**, **Top banner**, **Corner sash**, and **Award ribbon tab** avoid frosted-glass blur. **Frosted pill** uses a subtle translucent blur that looks great on a few games, so if most of your library is marked finished, one of the other four styles is slightly lighter to draw.

[Help home](README.md)
