# Community posts and news

When a non-Steam game has a saved match to a Steam game, its Community area can show posts from that game's Steam Community page. If Steam has no Community cards to show, Decky Metadata can show screenshots from the matched game's IGN listing instead. IGN screenshots are a fallback, not Steam Community posts.

![Steam Community content for a matched non-Steam game](../../assets/decky-metadata-community.png?cacheBuster=202610011846)

News and announcements from the matched Steam game can also appear in Steam's Activity area. Decky Metadata adds that news for the non-Steam game. It does not replace Steam's normal Activity area.

Decky Metadata shows most kinds of news post that Steam shows for its own games: updates, game releases, beta releases, contests, livestreams, and discounts on DLC or items. Like Steam, it leaves out discounts on the game itself and posts that promote other games. It keeps about 10 posts for each game.

With **Match games automatically** on (the default), Decky Metadata can also find a Steam match while refreshing news for a game with saved details but no Steam match. Turn it off under **Settings → Metadata** to stop automatic matching when you open games and refresh news. Games with a saved Steam match still show and update news, and **Refresh metadata** or **Edit Metadata...** can still match a game when you choose. See [matching games automatically](editing-games.md#match-games-automatically).

To choose the language for this news, open **Settings → Metadata → Steam text language**. Keep **Use Steam language** (the default) or choose a language such as English. The same setting controls [Steam descriptions and genres](editing-games.md#choose-a-steam-text-language).

News uses that language when the publisher provides a translation. Some news, including Steam's general news feed, stays in English; a post can also stay in English if the publisher did not translate it.

![Steam Activity news for a matched non-Steam game](../../assets/decky-metadata-activity-news.png?cacheBuster=202610011846)

To remove a game's saved metadata, open **Edit Metadata...** and go to
**Advanced**. Select **Remove Metadata** and confirm. This also removes the
game's added Activity news. The editor closes and returns you to the game
page. The compatibility badge in **Game Info** goes back to its original
state. Decky Metadata does not match the game again by itself, so the news
does not come back. To open the editor, see [Get started](../../README.md#get-started).

## Rate a news post

Open a news post, go to the bottom, and select **Rate Up** or the thumbs-down button.

![Rate Up and thumbs-down buttons at the bottom of a news post](../../assets/decky-metadata-news-rating.png?cacheBuster=20261226)

Your rating is public and comes from your Steam account, like a rating on Steam's own news. You do not need to own the game on Steam. You can switch between up and down, but Steam has no way to remove a rating.

You cannot rate some older news posts. The buttons appear, but they do nothing.

## If posts or news are missing

- Open **Edit Metadata...** and check the saved match on **Game Match**.
  Community posts and Activity news use that match.
- Community screenshots from IGN appear only as a fallback when Steam has no Community cards to show. An empty area does not mean IGN screenshots are guaranteed to be available.
- If you removed metadata, the injected Activity news is removed with it. Save the correct match again if you want the matched game's news to appear.
- If **Match games automatically** is off, an unmatched game is not matched when you open it or when news refreshes. Save a match in **Edit Metadata...**, use **Refresh metadata**, or turn automatic matching back on.
- News stays in English when the publisher did not translate it or Steam only provides the general news feed.
- After an update, games with news saved by an older version can take about a day to show new kinds of post and ratings.
