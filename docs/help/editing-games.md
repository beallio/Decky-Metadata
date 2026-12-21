# Edit a game's metadata

For any non-Steam shortcut or Steam game, select **Edit Metadata...** from
either of these menus:

- On the Library card, open **Options** or right-click the card.
- On the game page, select the gear icon.

For Steam games, **Edit Metadata...** opens to **Artwork** and also includes
**Details** (for marking a game as **Finished**), **HowLongToBeat** (when **Show
HowLongToBeat times** is enabled), and **PlayTime** (when PlayTime is enabled)
so you can browse artwork, adjust logo positioning, mark games finished, override
HLTB matching, or check playtime right from the game.

![Wobbly Life Game Match shows saved English and Load Steam text in French](../../assets/decky-metadata-editor.png?cacheBuster=2026122102)

**Edit Metadata...** is near the bottom of the menu, close to **Properties...**.
If SteamGridDB is installed, it is next to SteamGridDB's **Change Artwork...**.

The editor looks like Steam's Properties page. The game's name is at the top
of the sidebar. Move the D-pad to a page name to show that page. Press **A** or
**Right** to move into the page. Press **B** in a page to return to the sidebar.
Press **B** in the sidebar to leave the editor:

+ If you have unsaved changes, Steam asks you to choose **Save**, **Discard**,
  or **Cancel**.
+ If you do not have unsaved changes, you leave the editor.

The Steam or Home button does not show this prompt. If you leave that way, you
lose unsaved changes.

Pages in the sidebar:

- **Details**: Edit the title, description, developers, publishers, release
  date, or rating for non-Steam games. Below that, under **Store Categories**,
  turn any of the 11 Store categories on or off. At the bottom, under
  **Completion**, toggle **Finished game** on or off (for both Steam and
  non-Steam games). Any changed field shows **Edited** until you select
  **Save**.
- **Game Match**: Find a Steam game, load details for the current match or in
  another Steam text language, enter a Steam App ID, or search IGN for details.
- **Artwork**: Browse community artwork from SteamGridDB or apply official Steam
  artwork across **Cover**, **Wide cover**, **Hero background**, **Game logo**,
  and **Game icon** slots. It works like the Steam library: `L1`/`R1` or the
  D-pad on the tabs switch tabs, **A** applies an image, **X** opens filters
  (including **Official Steam only**), **Y** changes the SteamGridDB game, and
  **Options** opens a menu for the image (including **Crop & fit…** on static
  Cover, Wide cover, and Hero background images, where you can move with the
  D-pad or stick, zoom with `L1`/`R1`, cycle Fill/Blur/Dark edge modes with
  **X**, reset with **Menu**, and press **A** to crop and apply). More images
  load as you scroll. To
  show each image's author or size, turn on **Show author on artwork** or
  **Show image size on artwork** under **Settings → Artwork**. You can also
  switch between the Library-style blurred header and a solid header with
  **Translucent artwork header** under **Settings → Artwork**. For a
  Steam game, the editor opens on Artwork; when the default tab has artwork,
  focus starts on the first one. The **Manage** tab shows the current artwork
  for each slot (for a Steam game, Steam's official art when no custom art is
  set) and lets you pick local image files, apply a transparent placeholder,
  clear slots, lock artwork from automatic updates, and adjust the **Logo
  position** over the hero banner. While browsing Artwork, the editor sidebar
  collapses into a compact icon rail that shows the game icon, and expands when
  focus returns to it.
- **HowLongToBeat**: Choose which game's times to show on the Library game page
  for a non-Steam or Steam game.
- **Compatibility**: Choose a [compatibility status](compatibility-status.md#choose-a-status-for-one-game)
  for a non-Steam game.
- **Shortcut Name**: Use the Steam name, restore the original name, or forget
  the saved name history for a non-Steam game.
- **PlayTime** (shown when PlayTime is enabled): View this game's total time,
  session count, and last played date, jump straight to **Game activity** or
  **Manual adjust**, or set a per-game tracking rule (**Track normally**,
  **Pause**, **Hidden**, or **Ignore**).
- **Advanced**: Remove saved metadata for this game.

![Details tab scrolled to Store Categories and the Completion finished toggle](../../assets/decky-metadata-editor-details.png?cacheBuster=20261216)

![Artwork browser showing Official Steam and SteamGridDB covers](../../assets/decky-metadata-artwork-browser.png?cacheBuster=20261203)

![Crop & fit modal for a Hero background](../../assets/decky-metadata-crop-modal.png?cacheBuster=20261203)

![Logo position editor with live Game View preview](../../assets/decky-metadata-logo-positioner.png?cacheBuster=20261203)

## Add or correct a Steam match

A Steam match connects your non-Steam game to the right Steam store entry so Decky Metadata can use that game's details and other available information. Check the game title carefully before applying a match, especially when several games have similar names or editions.

1. On **Game Match**, enter the game's name and select **Search Steam**.
   **Search Steam** always searches the US Steam store in English. If the game
   is sold only in another region or only under a localized name, it may not
   appear; use **Enter ID...** instead (see below).
2. Select a result to open **Review game details**. Check the title, cover,
   description, and the details shown. The review does not show whether the
   result is a base game, demo, or DLC, so check the title and cover carefully.
3. Select **Apply** to load its Steam details into the form, or **Cancel** to
   close the review without changing the form and return to the result.
   **Apply** does not save.
4. Select **Save** to store the match and the details.

Searching, opening the review, and applying a match do not change saved
metadata until you select **Save**. Fields filled from Steam that are not saved
yet are marked **From Steam, not saved** in amber. Using a match does not
rename your shortcut. If **Automatically apply Steam artwork** is on in
**Settings → Artwork**, **Save** also applies the matched game's Steam artwork;
with **Preserve existing artwork** off, this replaces your custom artwork.
Steam search needs an internet connection.

### Enter an app ID or page link instead

On **Game Match**, under **Enter a Steam App ID**, select **Enter ID...**. In
the **Steam App ID** dialog, enter the game's ID or paste its Steam Store,
Community, or SteamDB URL, then select **Apply**. This closes the dialog and
loads its details into the form without saving them. Select **Save** to store
the match. Use this option if **Search Steam** does not find the game,
including when the game is not sold in the US store or is listed under a
different name.

An invalid app ID or link shows a warning and changes nothing. Select **Cancel**
in the dialog to close it without changing the form.

At the bottom of **Game Match**, under **Search IGN**, enter a game name and
select **Search** to search IGN, not Steam. Select a result to open
**Review game details**. Select **Apply** to load the IGN details into the form,
or **Cancel** to return without changing it. **Apply** does not save and does
not choose a Steam match; select **Save** to store the details.

To correct a match, choose another Steam result or enter the correct app ID.
To clear the match, select **Enter ID...**, leave the dialog's field empty,
select **Apply**, then select **Save**.

To reload the current match, go to **Current match** on **Game Match** and
select **Load from Steam**. This fills the form with current Steam details
without saving them. Select **Save** to store the details. If the game has no
saved Steam match, the row is disabled and its label shows **No Steam match**;
choose a Steam match or enter a Steam App ID first. While the data loads, the
button reads **Load from Steam (Updating)** and is disabled. **Game Match** is
not available for Steam games.

To delete all saved metadata for this game, go to **Advanced** and select
**Remove Metadata**. In **Remove Metadata?**, select **Remove Metadata** to
confirm. The **Metadata removed** message shows the game's name. The editor
then returns to the game page.

Decky Metadata also stops automatic matching for that game. Opening the game,
news updates, **Missing metadata**, and **Refresh metadata** skip it. This block
stays even if you later load an IGN result and save it without a Steam match.
The block is removed only when you save a Steam App ID for the game or when you
select **Clear cache** under **Settings → Metadata** for all games. **Clear
cache** also removes all saved non-Steam matches and metadata and resets the
HowLongToBeat cache, and it does not look up games again.

## Match games automatically

Under **Settings → Metadata**, turn **Match games automatically** on or off.
When it is on and you open an unmatched non-Steam game, Decky Metadata looks up
details for it automatically. When it is off, opening a game does not start a
lookup, and Steam news updates do not start a new name search for a game without
a saved Steam match. Saved matches and your edits stay. **Refresh metadata** and
**Edit Metadata...** still match games when you use them.

Automatic lookups for opening a game search IGN by name in English. **Refresh
metadata** and Steam news updates start with Steam:

- **Refresh metadata** uses your saved Steam App ID first. If you have not saved
  one, it searches the US store for the shortcut name in your **Steam text
  language**, then in English. It then searches your Steam account's store
  country if needed. If Steam does not provide enough details, **Refresh
  metadata** can also look up the game on IGN. **Search Steam** on **Game Match**
  always searches the US store in English.
- Steam news updates use a saved Steam match first. For saved games without a
  Steam match, they can search Steam by name in the same way, but only while
  **Match games automatically** is on and the game was not removed with
  **Remove Metadata**. News updates also only look at games with saved details;
  they do not add metadata to a game with no saved details. Use **Refresh
  metadata** or **Edit Metadata...** for that.
- Localized name searches can match names in Japanese, Chinese, Korean, or
  Russian. If Decky Metadata finds no match, it searches in English. The English
  search skips a title when removing non-Latin letters leaves only one word. For
  example, `Deck` alone is not enough to match `麦动 Deck`.
- If Steam cannot provide details in the country you connect from, Decky
  Metadata tries your account's store country, then the United States. For
  example, if your account's store country is Japan, you can match a game sold
  only in Japan and load its details.

A saved Steam App ID also takes priority when Metadata chooses a ProtonDB
rating for the shortcut. Correcting or clearing the match updates badges that
are already on screen. If no valid ID is saved, badge matching can use the
shortcut's name instead. See [ProtonDB ratings](protondb-badges.md).

## Choose a Steam text language

1. Open the Quick Access Menu and select **Decky → Decky Metadata**.
2. In **Settings → Metadata**, open **Steam text language**.
3. Keep **Use Steam language** (the default) to follow Steam, or choose a
   language such as English.

For matched non-Steam games, this setting controls the Steam description,
genres, and [Steam news](community-and-news.md). It lists the languages Steam
provides game text in, plus **Use Steam language**. The plugin's menus and
messages can be available in more languages than Steam game text. For example,
you can use the plugin in Arabic, but Steam game text falls back to English
because Steam does not provide game text in Arabic. When the store page has no
text in the language you chose, Steam also falls back to English. Game names,
developers, publishers, and release dates stay in English. IGN details also
stay in English.

Steam news can fall back to a different feed when Steam has no news in your
chosen language, so some news items may appear in English or another language.

Changing the setting does not replace a saved description. If the saved text
is in a different language, open **Edit Metadata... → Game Match**. The page
shows the saved language as **Steam text language:** followed by the language,
and a **Load Steam text in** *language* button for the language you chose in
Settings. Select it to load the description and genres, review the text, then
select **Save**.

![Wobbly Life Game Info shows French description with English interface](../../assets/decky-metadata-gameinfo-localized.png?cacheBuster=2026122102)

## Save your changes

Steam, IGN, and HowLongToBeat results only fill the form. Select **Save** to
store them. **Apply HLTB game** checks the game number or link you enter and
shows the game it finds. See [Choose the HLTB game for a game](hltb.md#choose-the-hltb-game-for-a-game).

Fields you change are marked **Edited** in blue. Fields filled from Steam that
are not saved yet are marked **From Steam, not saved** in amber. Steam data the
form does not show, such as screenshots, news, and compatibility, also counts
as a change.

A blue dot next to a page name shows that the page has unsaved changes.
Select **Save** at the bottom of the sidebar or press **X**. The label shows the
number of changes, for example **Save (3)**. You cannot save if nothing has
changed. The **Metadata saved** message shows the game's name.


## Descriptions and release dates

Description edits, including clearing the field, stay in place while an applied
Steam match finishes loading. Other fields can still receive the new source data.

The description field and Game Info use the saved short summary when available,
then the saved longer description. Imports keep the source's wording.
If a source has no usable summary, its longer text supplies the description.
Empty or image-only list items do not block this fallback.
Paragraphs and list items keep their spacing in Game Info.

You can replace the description with your own text, including line breaks and
literal text such as `<pilot>`, or clear it. Save applies your description edit.
Saving a different field keeps the existing description and release date.
An automatic lookup for the Steam name also keeps your saved game details.

Release dates are saved as complete calendar dates, not timestamps. Changing
timezone does not change the saved day. On the first load after this update,
older saved timestamps are converted once, keeping their local calendar day
at conversion. This does not repair a date that was already wrong. Correct it
on **Details**, or import the game's metadata again. The conversion does not
change other saved game details or settings.

Enter a complete date such as `2024-03-10`. Clearing the field saves an empty
date. Unknown or incomplete source dates can remain empty; a valid announced
future date can be saved. This does not change which source release is selected.

## Preview or restore the shortcut name

After you save a valid Steam match, **Shortcut Name** can show the current
shortcut name and the name Steam uses for the matched game. Decky Metadata
does not rename a shortcut by itself.

- Select **Use Steam name** to review the new name. Confirm **Use Steam name**
  to rename the shortcut.
- If you changed the name through Decky Metadata, select **Restore original
  name** to review it. Confirm to restore that exact name.
- **Forget saved name history** removes only the record of the original name.
  It does not change the shortcut name.

These actions take effect when you confirm them. They do not use **Save**.

**Use Steam name** appears only when Steam can rename the shortcut, a Steam
match is saved, Steam has a name for the matched game, the current name differs
from that name, and saved history does not show that the name changed outside
Decky Metadata. An unsaved Steam match does not enable it; select **Save**
first.
**Restore original name** appears only when Decky Metadata renamed the shortcut
and saved its original name, and the shortcut name still matches the last name
applied. If the shortcut name changed outside Decky Metadata, both rename and
restore are unavailable; select **Forget saved name history** to clear the saved
history so you can rename again. If Steam cannot find or rename the shortcut
(for example, the shortcut has a derived ID or Steam cannot rename shortcuts),
the editor explains why the action is unavailable.

Your personal SteamGridDB artwork stays in place when Decky Metadata adds game details. The running game's icon also appears in the Steam Menu.

## Why is the Store link missing?

On a non-Steam game's page, **Game Info** hides the **Store** link when Steam
does not sell the matched game in your account's store country. Otherwise,
the link would open a page that says “This item is currently unavailable in
your region.” You can still keep the match and its details.

**Game Info** also hides the **Store** link for delisted games. These are
games that Steam has removed from sale. Links to DLC and the Points Shop
appear when available.

![Game Info page for a matched non-Steam game showing details, compatibility, and quick links](../../assets/decky-metadata-gameinfo-top.png?cacheBuster=20261203)

## Find missing game details or start again

In Settings, open the **Metadata** tab. **Missing metadata** shows how many
non-Steam games lack complete details. Select **Refresh metadata** to find
and save the missing details. If you saved a Steam App ID, Decky Metadata uses
that ID instead of looking for another match by name.

**Refresh metadata** skips games with complete details and games you removed
with **Remove Metadata**. To update one of these games, open
**Edit Metadata... → Game Match**. Select **Load from Steam** for the current
match, or [enter a Steam App ID](#enter-an-app-id-or-page-link-instead)
to change the match. Review the details and select **Save**.

To remove saved non-Steam matches and details for all games so they can be
matched again, select **Clear cache**. It also clears the **Remove Metadata**
block for every game and resets the HowLongToBeat cache. **Clear cache** does
not look up games again; to match all games again, select **Refresh metadata**.
To remove saved details for only one game, use **Remove Metadata** on
**Advanced** in that game's editor.

To update the list of games Steam no longer sells, open the **Metadata** tab
in Settings and select **Refresh delisted games** under **Delisted Steam games**.

For installation, see [Install Decky Metadata](installation.md).
