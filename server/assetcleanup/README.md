# Recover deleted attachments and images

## Prepare the deployment

1. Apply the Beskar Liquibase change log before you deploy the server. Check that
   `core.asset_recovery` exists. The change adds a table. It does not copy old files.
2. Create a private recovery bucket on the upload account and endpoint.
   Use Standard storage. In R2, open the recovery bucket. Select **Settings →
   Object Lifecycle Rules → Add rule**. Set deletion to 30 days after object creation.
   Leave the prefix empty. Apply this rule only to the recovery bucket.
3. Create an Object Read & Write token for the recovery bucket only.
   Put its S3 key pair in the deployment secret store. Do not use the token value
   as the secret key. Set these values in the server environment.

```dotenv
RECOVERY_S3_BUCKET=teddox-recovery-dev
RECOVERY_S3_ACCESS_KEY_ID=<recovery access key ID>
RECOVERY_S3_SECRET_ACCESS_KEY=<recovery secret access key>
ASSET_CLEANUP_PURGE_ENABLED=false
WHITEBOARD_STAGING_CLEANUP_ENABLED=false
WHITEBOARD_ASSET_V2_CLEANUP_ENABLED=false
```

The recovery client uses STORAGE_S3_ENDPOINT and STORAGE_S3_REGION.
Switch the upload endpoint to R2 before you supply R2 recovery credentials.
The recovery bucket has no upload prefix. Both clients run in the same process.
Keep enough temporary disk space for one file per concurrent copy.
The two whiteboard workers have separate deletion paths. These switches pause
their background jobs. They do not disable upload rollback or cancellation.

4. Run `./docker/scripts/validate-config.sh --env docker/env/dev.env` on the
   development host. Deploy the updated server and configuration.
5. Test with a disposable database and buckets. Enable cleanup and purge only
   there. Set ASSET_CLEANUP_DRY_RUN=false for the test. Check that a file in
   a saved draft remains active. Remove all references to another test file.
   Wait for the orphan and purge grace periods. Verify that the recovery
   bucket has a copy and that the original is gone.

## Restore a file

Use the existing authenticated cleanup admin routes. Enable
ASSET_CLEANUP_ADMIN_ENABLED and set ASSET_CLEANUP_ADMIN_TOKEN.
Send the admin token in the X-Asset-Cleanup-Admin-Token header.

- POST /api/v1/admin/asset-cleanup/restore/attachments/{assetId}
- POST /api/v1/admin/asset-cleanup/restore/images/{assetId}

Open the file in Teddox. Add a reference to prevent another cleanup.
The recovery record stores the deletion time, key, size and SHA-256 digest.
A record does not guarantee the copy still exists. The bucket rule expires
the copy even if you restore the file. For files purged before this change,
use the original provider's recovery procedure.

Keep production purge off until these checks pass. The background worker
requires ASSET_CLEANUP_ENABLED=true, ASSET_CLEANUP_PURGE_ENABLED=true and
ASSET_CLEANUP_DRY_RUN=false to delete files. The worker keeps the original
if it cannot verify the copy. Check the server logs for purge errors.

## Recovery record expiry

Each mark pass removes up to 1,000 recovery records, oldest first.
The 30 days start when the worker saves the verified copy (copied_at).
A replacement copy restarts this period. The default mark interval is one hour.
The worker skips locked rows and tries again on the next pass.

ASSET_CLEANUP_ENABLED controls the automatic schedule. A manual mark pass
also runs this check. ASSET_CLEANUP_DRY_RUN reports the batch size without
deleting records. ASSET_CLEANUP_PURGE_ENABLED controls file deletion separately.
Check ExpiredRecoveryRecords in the mark result. The R2 lifecycle rule must
expire the files separately. Keep the rule at 30 days to match the database.

## Local tests

Run `go test ./server/assetcleanup ./server/storage` from the repository root.
Install the Liquibase CLI. Set BESKAR_RECOVERY_TEST_DSN to an empty disposable PostgreSQL database to
also test the database changes. The test creates and drops its own core schema.
