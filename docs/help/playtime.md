# Track your play time

PlayTime records how long you play each game, including non-Steam games. Each
Steam account on the Deck has its own history. PlayTime is off until you turn it
on.

## Start with your account

PlayTime settings show the **Active Steam account** at the top. PlayTime records
and shows time for that account. To use another account, switch Steam accounts
and reopen Settings.

Accounts keep separate histories, but this is not a privacy barrier: all Steam
accounts on a Deck share one Linux user, so anyone using Desktop Mode can read
every account's PlayTime data and sync settings.

## Turn on PlayTime

1. Open **Decky Metadata** from the Decky Quick Access Menu. This opens Settings;
   PlayTime is a tab there.
2. Open **PlayTime** and check the **Active Steam account**.
3. Turn on **Enable PlayTime**.
4. Leave **Show in context menu** on if you want a **PlayTime Activity...**
   shortcut right in each game's **Options** menu (it stays greyed out until
   that game has recorded playtime).

![PlayTime settings tab showing Enable PlayTime, Show in context menu, and Reports & tools](../../assets/decky-metadata-playtime-settings.png?cacheBuster=20261216)

If the separate **PlayTime** Decky plugin is installed and enabled, Decky
Metadata shows a notice and does not record time. Disable or uninstall that
plugin first to avoid counting time twice.

If another plugin, such as NonSteamLaunchers, also tracks playtime, Steam's game
page may show that plugin's number. Your PlayTime history is not changed. To see
Decky Metadata's number, turn off playtime in the other plugin and restart your
Deck.

## Controls

- Use the D-pad or stick to move, **A** to select, and **B** to go back.
- On-screen hints show what **A**, **B**, **X**, **Y**, and **Menu** do in the
  current screen.
- In Reports, **L1** and **R1** switch between **Weekly**, **Monthly**, and
  **All time**.
- **LT** and **RT** move to the previous or next week, month, or day.
- **X** opens **Filter**; **Y** opens the sort menu.
- **Menu** opens **More actions**. Use **Refresh** there to reload report data.

## Read reports

Reports has **Weekly**, **Monthly**, and **All time** views. Move to **This
device** for time recorded here or **All devices** for synced devices. The
report changes as soon as you move to one; you do not need to press **A**. The
summary shows **Total**, **Daily average**, **Active days**, and **Sessions**.

Select a game to open its **Game activity**. Select a day in the **By day** bars
to open that day's **Daily report**. You can also open any game's activity
screen directly from its **Options** menu (**PlayTime Activity...**) or from
**Edit Metadata... → PlayTime**.

![PlayTime Monthly report with playtime share bar, daily chart, and games list](../../assets/decky-metadata-playtime-reports.png?cacheBuster=20261216)

![PlayTime Game Activity showing yearly breakdown, sessions, and Finished toggle](../../assets/decky-metadata-playtime-activity.png?cacheBuster=20261216)

### Filters and totals

**Filter** narrows the **Games** list only. You can search by game, then limit by
**Library source**, **Activity**, **Finished status** (**All games**,
**Finished**, or **Unfinished**), or **Minimum playtime**. The summary totals,
share bar, and percentages still cover the full period. Remove a filter from
its chip, or select **Clear filters**.

Sorting changes the order of the game list only. You can also mark or unmark any
game as **Finished** directly from a report row's **Options** menu or from the
**Mark as Finished** / **Finished** button at the top of its **Game activity**
screen. See [Mark games as finished](finished-badges.md).

### Daily report

A day shows its **Day breakdown**, a 24-hour **Day timeline**, and **Games
played**. Select a timeline block to jump to that session. Select a game, then
**Sessions**, to show its sessions for the day, where you can edit or delete
them.

To step only through days you played, turn on **Settings → PlayTime → Skip days
without playtime**. **Previous**, **Next**, **LT** and **RT** then go to the
nearest day with recorded playtime.

## Manage precise totals and sessions

Open **Settings → PlayTime → Manage playtime** and select **Manage**. Search for
a tracked game, or select **+ Add library game** and type part of a title to
find a game with no recorded time. Select the game, set its total and choose
**Apply**. Games marked **Hidden** or **Ignore** do not appear.

![Manage playtime screen showing tracked games, Add library game, and Clean up short sessions](../../assets/decky-metadata-playtime-manage.png?cacheBuster=20261216)

**Adjust total** shows the current total and the new total. Use the quick
buttons, the steppers, or **Use steppers** / **Type exact time** to set a
precise time. **Reset** restores the current total; **Apply** replaces the
game's total with the new one.

**Sessions** lists recorded sessions. Select one to edit its **Session date**,
**Start time**, and duration, or to delete it. Use **Load older sessions** for
more. **Delete game history** removes every session and cannot be undone.

**L1** and **R1** switch between **Adjust total** and **Sessions**. If sync is
on, changes and deletions here also apply on your other synced devices.

## Clean up short sessions

Accidental launches can leave sessions only a few seconds long. Open
**Settings → PlayTime → Manage playtime**, then select **Clean up short
sessions** to clean every game, or open a game and select **Remove short
sessions** to clean only that game.

A preview shows how many sessions and how much time will be removed. Confirm
with **Remove sessions**; the confirmation starts on **Cancel**. Cleanup counts
recorded sessions under 60 seconds on every device, including linked, imported,
and synced sessions. Cleaning all games also includes hidden and ignored games.
Manual corrections are kept. Totals decrease everywhere, and synced deletions
cannot be undone.

## Link games

Open **Settings → PlayTime → Linked games**. The **Game associations** page
combines different versions of a game under one parent, so reports show one
combined total. Each game can belong to only one group, and linking or unlinking
never deletes sessions.

- **Create group**, then pick the game that should be the main game. That game
  becomes the group's parent; turn on the other games under **Members** to share
  its playtime.
- To change a group, use **Add games**, **Change parent**, **Detach**, or
  **Dissolve**.
- Detaching a member or dissolving a group leaves every session in place.

When sync is on, the game list also shows games played on your other devices,
with the device that recorded each one, for example **This device** or
**Living room PC**. To add this device's copy to a group made on another device,
open that group and use **Add games**. Links and unlinks reach your other
devices on their next sync.
If two devices change the same game's link, the newest change wins. Games that
Decky Metadata matched to the same Steam game link by themselves, so the same
non-Steam game on two devices counts as one game. Linked games share one
**Finished** flag: marking any of them finished marks the whole group.

Under **Tracking**, **Show merged playtime on parent games** shows the combined
time on the parent game in your Steam Library. Reports always combine linked
games, whether this option is on or off.

## Tracking exceptions

By default, games are recorded and included in reports. Open **Tracking rules**
in Settings to add an exception:

- **Pause:** stop recording new time. Existing sessions stay.
- **Hidden:** keep recording, but leave the game out of reports.
- **Ignore:** stop recording and leave the game out of reports.

To remove an exception, open the game's status and choose **Track normally**.
Confirm **Remove tracking rule?**; the game returns to normal tracking, and its
existing sessions stay unchanged.

## Break reminders

Under **Tracking**, set **Break reminder interval** to **Off** or a number of
minutes. While you play, Decky Metadata shows **Time for a break** when the
interval passes.

## Backup & export

Open **Settings → PlayTime → Backup & export** to back up or export the active
Steam account's play-time history. Exports save to your **Downloads** folder by
default, or you can select **Choose folder** to pick another location.

- **Full backup (.zip):** Saves everything in one restorable archive — your
  sessions, game list, linked games, tracking rules, finished flags, and
  preserved covers for removed non-Steam games.
- **Export JSON:** Saves a readable JSON file with your games, sessions,
  linked groups, tracking rules, and finished flags.
- **Export CSV:** Saves a spreadsheet-friendly CSV summary of playtime totals,
  session counts, first/last played dates, and finished status for each game.
- **Restore backup:** Pick a Decky Metadata `.zip` backup (or a `.db` database
  file), review how many games and sessions it contains, and choose **Merge with
  current data** (recommended — keeps newer local sessions while filling in
  missing history) or **Replace current data**. Decky Metadata automatically
  saves a safety backup first before making any changes.

## Import old PlayTime plugin data

If unimported data from the older standalone **PlayTime** Decky plugin is found
on this device, an **Import old PlayTime plugin data** section appears at the
bottom of **Settings → PlayTime** (this section is hidden when no unimported
data is available). Select **Import from PlayTime plugin → Import** to copy the
history without changing the old plugin's files. If its shared data was saved
before it supported multiple Steam accounts, choose the one account that should
receive it.

## Choose which devices to view

Use **This device** to see time recorded on this Deck, or **All devices** to see
combined time from synced devices. The device list shows **Last synced** for each
device. Last sync shows when data arrived, not whether a device is online. See
[Sync play time between devices](playtime-sync.md) to set up syncing.

## If play time looks wrong

- **Play time is doubled:** Make sure the separate **PlayTime** Decky plugin is
  disabled or uninstalled.
- **A game is missing or not tracked:** Check **Tracking rules** in Settings. It
  may be paused, hidden, or ignored.
- **A total is wrong:** Use **Manage playtime** to adjust the total or fix an
  individual session.
- **Another device's time is missing:** Check that it has synced and uses the
  same Steam account. See [sync troubleshooting](playtime-sync.md#troubleshooting).

[Help home](README.md)
