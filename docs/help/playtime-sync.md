# Sync play time between devices

Sync lets PlayTime combine data from devices signed in to the same Steam
account. PlayTime syncs automatically about a minute after you finish playing;
you can also select **Sync now**. To view local or combined totals, use the
**This device** / **All devices** switch in PlayTime.

Choose one sync method: Syncthing or Cloudflare R2.

## Option 1: Syncthing

Syncthing is free and does not need an account or access keys. Your devices
need to be online at the same time to sync, unless you use an always-on
computer as a relay.

1. Install Syncthing on each device. On a Steam Deck, you can use the
   **Syncthing (Rust)** Decky plugin; on another device, install Syncthing there.
2. In Syncthing, pair the devices with each other once.
3. On each device, sign in to the same Steam account and open
   **Settings → PlayTime → Sync → Configure Syncthing**.
4. Decky Metadata creates a folder for that Steam account. By default, it is
   under your home folder at `PlayTime Sync/<id>`.
5. Select which paired devices can share that folder. Do this on each device.

Each device writes only its own file, so devices do not overwrite one another.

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
3. In Gaming Mode, open **Settings → PlayTime → Sync → Import R2 credentials**
   and select the file.
4. Select **Test connection**. Repeat these steps on each device signed in to
   this same Steam account, using the same credential file.
5. After importing, delete the JSON file from Downloads. Keep it private; it
   contains the secret access key.

To stop using R2, select **Disconnect R2** in PlayTime, then revoke or delete
the token in the Cloudflare dashboard under **R2 → Manage API tokens**.

## Troubleshooting

- **Syncthing says “Not detected”:** Make sure Syncthing is installed and
  running on this device.
- **File browser stays open after you leave settings:** Press **B** to close it.
  Automatic closing needs a Decky Loader version that supports cancelling file
  selection.
- **R2 test connection fails:** Check the Account ID and bucket name for typos;
  the bucket name must be lowercase. Confirm the token has **Object Read &
  Write** permission and is limited to the correct bucket.
- **Another device is missing:** It may not have synced yet. Make sure it is
  signed in to the same Steam account. For Syncthing, both devices must be
  online together unless an always-on computer relays the sync.

[PlayTime help](playtime.md) · [Help home](README.md)
