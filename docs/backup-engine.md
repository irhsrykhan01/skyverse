# SkyVerse Backup Engine (SBE)

SBE stores verified SQLite snapshots in a private Backblaze B2 bucket. SQLite remains the live database; B2 is the independent off-server recovery copy.

## What is backed up

- The complete active SkyVerse SQLite database, including users, Premium records, wallets, Coin, Limit-related records, transactions, group settings, redeem-code data, and every other table stored in that database.
- WhatsApp authentication/session files are deliberately excluded. A replacement VPS may need a fresh WhatsApp pairing.

## Backblaze setup

1. Create a private B2 bucket, for example `skyverse-backups`.
2. Create an Application Key scoped to that bucket with read, write, and list-file permissions.
3. Keep the Key ID and Application Key private. Never put them in GitHub or send them in chat.
4. Configure the environment variables below in the Pterodactyl server.

```env
SBE_ENABLED=true
SBE_AUTO_RESTORE=true
SBE_INTERVAL_HOURS=6
B2_KEY_ID=your_key_id
B2_APPLICATION_KEY=your_application_key
B2_BUCKET=skyverse-backups
B2_BUCKET_ID=your_bucket_id
```

`B2_BUCKET_ID` can be omitted when the scoped Application Key returns its bucket ID. If authorization cannot resolve it, copy the bucket ID from Backblaze and set it explicitly.

## Backup behavior

- SBE attempts a cloud backup at startup when no recent cloud snapshot exists, then every configured interval (default: six hours).
- `.backup` creates an immediate owner-only backup.
- `.backupstatus` shows current state and the most recent successful backup known to this process.
- `.backuplist` lists the newest cloud snapshots.
- Every snapshot is checked with SQLite integrity validation, uploaded under a unique timestamped name, downloaded again, and verified with SHA-256 before `latest.json` is updated.
- The timestamped snapshots are not automatically deleted. This intentionally favors recovery safety; monitor B2 storage usage and configure lifecycle rules only after deciding how long you need recovery history.
- SBE never uploads WhatsApp session credentials.

## Moving to a new VPS / panel

1. Deploy the same or a compatible SkyVerse version to the new VPS.
2. Before the first start, set the B2 environment variables and `SBE_ENABLED=true`.
3. Ensure the new server has no existing `DATABASE_PATH` SQLite file and no adjacent `.backup` file. Do not upload an empty database first.
4. Start SkyVerse. Before opening SQLite, SBE checks B2, verifies the latest snapshot, and restores it only when both local database files are absent.
5. Check `.backupstatus` and `.backuplist` after the bot connects. Pair WhatsApp again if required.

## Safety notes

- If a local primary database or local `.backup` exists, cloud auto-restore is skipped. This prevents accidental overwrites.
- If the cloud snapshot fails checksum or SQLite integrity validation, startup stops rather than silently creating a new database over the recovery path.
- Keep a separate copy of the B2 Application Key. If it is lost, B2 data cannot be accessed with that key.
- Do not enable B2 lifecycle deletion rules until you have confirmed the recovery window you want.