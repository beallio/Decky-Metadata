# Sync play time between devices

Sync lets PlayTime combine data from devices signed in to the same Steam
account. Sync is not a live connection: data moves when a sync runs,
automatically about a minute after you finish playing or when you select
**Sync now**. To view local or combined totals, use the **This device** /
**All devices** switch in PlayTime.

Each provider has its own action in **Settings → PlayTime → Sync**. Folder sync
uses **Folder sync → Configure**; Cloudflare R2 uses **Import R2 credentials**.
Only one method syncs at a time; setting up a provider makes it the active
method.

## Option 1: Folder sync (Syncthing, Dropbox, Nextcloud, rclone)

Folder sync is free and works with any file synchronization tool you already
use. Decky Metadata writes this device's snapshot (`<device-id>.db`) to a local
folder and imports snapshots placed in that folder by your other devices.
Because each device writes only its own file, devices do not overwrite one
another.

1. On each device, sign in to the same Steam account and open
   **Settings → PlayTime → Sync**, then select **Folder sync → Configure**.
2. Use the default folder (`~/homebrew/data/Decky-Metadata/playtime-sync/<account>/`)
   or select **Choose folder** to pick a folder already managed by your sync tool.
3. Select **Enable folder sync**. Decky Metadata creates the folder and adds a
   `.stignore` file so Syncthing ignores temporary files while snapshots are
   being written.
4. In your sync tool (**Syncthing**, **Dropbox**, **Nextcloud**, **rclone**,
   etc.), share that exact folder across the devices signed in to this Steam
   account.
5. Select **Sync now** once on each device to publish its initial snapshot and
   import peer snapshots that have arrived.

To stop syncing to the folder, open **Folder sync → Manage** and select
**Turn off**. Your local history and any files already in the folder are kept.

## Option 2: Cloudflare R2

R2 is for people comfortable managing cloud storage credentials. You need your
own Cloudflare account and payment method. Cloudflare's free tier includes
10 GB of storage, 1 million write operations, and 10 million read operations
per month, with no download fees. PlayTime normally uses a few MB and about a
thousand operations per month. **R2 has no hard spending limit**; Cloudflare
only sends email alerts. Limit the access token to one bucket and keep the
credentials private.

### Create a bucket and token

1. Create or sign in to a Cloudflare account and open **R2**. Add a payment
   method; Cloudflare requires one even for the free tier.
2. Create one bucket for this Steam account. Bucket names can contain only
   lowercase letters, numbers, and hyphens; for example,
   `playtime-mydeck-steamname`.
3. Create an R2 API token with **Object Read & Write** permission. Choose
   **Apply to specific buckets only** and select this bucket.
4. Copy the **Account ID**, **Access Key ID**, and **Secret Access Key**. The
   secret is shown only once.

### Import credentials on your Deck

1. On a computer or in Desktop Mode, create a text file named, for example,
   `playtime-r2.json`. Its entire contents must be this single line, with your
   own values in place of the examples:

   ```json
   {"accountId": "...", "bucket": "...", "accessKeyId": "...", "secretAccessKey": "..."}
   ```

2. Put the file in the Deck's **Downloads** folder, or another folder you can
   browse to.
3. In Gaming Mode, open **Settings → PlayTime → Sync** and select
   **Cloudflare R2 → Import R2 credentials**, then choose the file.
4. Importing applies the credentials at once and switches sync to R2. A review
   window then shows the bucket and endpoint; select **Done** to close it.
5. Select **Test connection** if you want to check the setup. The test only
   reports whether the saved credentials work; it does not save, change or undo
   anything. If it fails, you can test again after fixing the bucket or token.
6. Repeat these steps on each device signed in to this same Steam account, using
   the same credential file.
7. After importing, delete the JSON file from Downloads. Keep it private; it
   contains the secret access key.

To stop using R2, select **Disconnect R2** in PlayTime, then revoke or delete
the token in the Cloudflare dashboard under **R2 → Manage API tokens**.
Disconnecting removes the saved credentials; your recorded sessions are kept.

## Device activity

Each device row shows when data last arrived from that device. That is the last
known import, not whether the device is online. Select **Sync now** after fixing
a problem to retry; imported history is kept.

## Import existing data

If PlayTime has data from before this plugin, **Import from PlayTime** appears
in the same section.

1. Select the Steam accounts to import. All available accounts are selected at
   first.
2. If old data is not linked to a Steam account, choose which account it
   belongs to under **Assign legacy root data to Steam account**, or choose
   **Do not import**. If that data was already assigned, the account is shown
   instead.
3. Select **Import**. When it finishes, select **Done**.

If the import fails, select **Import** again after fixing the problem.

## Troubleshooting

- **Folder sync shows 0 peer files:** Make sure your external sync tool
  (Syncthing, Dropbox, Nextcloud, etc.) is running and sharing the exact folder
  shown under **Sync folder**, and select **Sync now** on your other device to
  publish its snapshot.
- **File browser stays open after you leave settings:** Press **B** to close it.
  Automatic closing needs a Decky Loader version that supports cancelling file
  selection.
- **R2 test connection fails:** Check the Account ID and bucket name for typos;
  the bucket name must be lowercase. Confirm the token has **Object Read &
  Write** permission and is limited to the correct bucket. Testing again does
  not change the saved setup.
- **Another device is missing:** It may not have synced yet. Make sure it is
  signed in to the same Steam account, then select **Sync now** on it. For
  Syncthing, both devices must be online together unless an always-on computer
  relays the sync. A device row with **Sync failed** means its last import did
  not complete; fix the connection and select **Sync now** to retry.

[PlayTime help](playtime.md) · [Help home](README.md)
