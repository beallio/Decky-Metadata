# Track your play time

PlayTime records how long you play each game, including non-Steam games. Your
play time is kept separately for each Steam account on the Deck. PlayTime is
off until you turn it on.

## Turn on PlayTime

1. Open **Decky Metadata** from the Decky Quick Access Menu. This opens Settings;
   there is no separate PlayTime panel.
2. Open **PlayTime** in Settings.
3. Turn on PlayTime.

If the separate **PlayTime** Decky plugin is installed and enabled, Decky Metadata
shows a notice and does not record time. Disable or uninstall that plugin first
to avoid counting time twice.

## See your play time

PlayTime includes:

- **Reports** for weekly, monthly, and all-time totals, by game and by day.
- **Per-game activity** to see a game's recorded sessions and totals.
- **Manual time adjustment** to correct a game's recorded time.
- **Game associations** to combine a duplicate or child entry with its parent
game.
- **Tracking status** for each game: pause tracking, hide it from reports, or
  ignore it.
- Settings for time display, the first day of the week, break reminders,
  cover size, sort order, file-checksum game detection, and merged play time.

PlayTime also updates Steam's **Play Time** and **Last Played** fields for
non-Steam games.

## Use more than one Steam account

Each Steam account has its own PlayTime data, so accounts do not mix their
recorded time. This is not a privacy or security barrier: all Steam accounts on
a Deck use the same Linux user. Anyone using Desktop Mode on that Deck can read
every account's PlayTime data and sync settings.

## Import old PlayTime data

If you used the separate PlayTime plugin before, you can copy its saved data:

1. Open **Settings → PlayTime**.
2. Select **Import from PlayTime** and follow the on-screen steps.

Import copies the data and does not change the old plugin's files. If the old
plugin's shared data was saved before it supported multiple Steam accounts,
choose the one account that should receive it.

## Choose which devices to view

Use **This device** to see time recorded on this Deck, or **All devices** to see
the combined time from synced devices. The device list shows when each other
device last synced. See [Sync play time between devices](playtime-sync.md) to
set up syncing.

## If play time looks wrong

- **Play time is doubled:** Make sure the separate **PlayTime** Decky plugin is
disabled or uninstalled.
- **A game is missing or not being tracked:** Check its tracking status in
  **Settings → PlayTime**. It may be paused, hidden, or ignored.
- **Another device's time is missing:** Check that it has synced and uses the
  same Steam account. See [sync troubleshooting](playtime-sync.md#troubleshooting).

[Help home](README.md)
