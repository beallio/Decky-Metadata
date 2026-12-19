# Community posts and news

When a non-Steam game has a saved match to a Steam game, its Community area can show posts from that game's Steam Community page. If Steam has no Community cards to show, Decky Metadata can show screenshots from the matched game's IGN listing instead. IGN screenshots are a fallback, not Steam Community posts.

![Steam Community content for a matched non-Steam game](../../assets/decky-metadata-community.png?cacheBuster=202610011846)

News and announcements from the matched Steam game can also appear in Steam's Activity area. Decky Metadata adds that news for the non-Steam game. It does not replace Steam's normal Activity area.

To choose the language for this news, open **Settings → Metadata → Steam text language**. Keep **Use Steam language** (the default) or choose a language such as English. The same setting controls [Steam descriptions and genres](editing-games.md#choose-a-steam-text-language).

![Steam Activity news for a matched non-Steam game](../../assets/decky-metadata-activity-news.png?cacheBuster=202610011846)

To remove a game's saved metadata, open **Edit Metadata...** and go to
**Advanced**. Select **Remove Metadata** and confirm. This also removes the
game's added Activity news. The editor closes and returns you to the game
page. The compatibility badge in **Game Info** goes back to its original
state. Decky Metadata does not match the game again by itself, so the news
does not come back. To open the editor, see [Get started](../../README.md#get-started).

## If posts or news are missing

- Open **Edit Metadata...** and check the saved match on **Game Match**.
  Community posts and Activity news use that match.
- Community screenshots from IGN appear only as a fallback when Steam has no Community cards to show. An empty area does not mean IGN screenshots are guaranteed to be available.
- If you removed metadata, the injected Activity news is removed with it. Save the correct match again if you want the matched game's news to appear.
- Some news stays in English if the publisher did not translate it into the language you chose.
