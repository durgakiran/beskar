package assetcleanup

import (
	"context"
	"crypto/sha256"
	"errors"
	"fmt"
	"io"
	"os"
	"path"
	"strings"
	"time"

	"github.com/durgakiran/beskar/assetref"
	"github.com/durgakiran/beskar/core"
	"github.com/durgakiran/beskar/storage"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

func objectKey(kind, raw string) (string, error) {
	if kind == assetref.AssetTypeAttachment {
		return core.NormalizeAttachmentStoragePath(raw)
	}
	if kind != assetref.AssetTypeImage || !strings.HasPrefix(raw, "images/") || path.Clean(raw) != raw {
		return "", errors.New("invalid image storage key")
	}
	return raw, nil
}

func digest(ctx context.Context, store storage.Store, key string, size int64, dst io.Writer) (string, string, error) {
	body, meta, err := store.Get(ctx, key)
	if err != nil {
		return "", "", err
	}
	defer body.Close()
	if size < 0 || meta.Size != size {
		return "", "", errors.New("asset size does not match database")
	}
	hash := sha256.New()
	n, err := io.Copy(io.MultiWriter(hash, dst), io.LimitReader(body, size+1))
	if err != nil {
		return "", "", err
	}
	if n != size {
		return "", "", errors.New("unexpected asset length")
	}
	return fmt.Sprintf("%x", hash.Sum(nil)), meta.ContentType, nil
}

// S3 signing and retries need a seekable body. Bound memory independently of file size.
func copyVerified(ctx context.Context, src, dst storage.Store, from, to string, size int64, expected string) (string, error) {
	f, err := os.CreateTemp("", "asset-recovery-*")
	if err != nil {
		return "", err
	}
	defer os.Remove(f.Name())
	defer f.Close()
	sum, mime, err := digest(ctx, src, from, size, f)
	if err != nil {
		return "", err
	}
	if expected != "" && sum != expected {
		return "", errors.New("recovery checksum mismatch")
	}
	if _, err = f.Seek(0, io.SeekStart); err != nil {
		return "", err
	}
	if err = dst.Put(ctx, to, f, size, mime); err != nil {
		return "", err
	}
	return sum, verify(ctx, dst, to, size, sum)
}

func verify(ctx context.Context, store storage.Store, key string, size int64, sum string) error {
	actual, _, err := digest(ctx, store, key, size, io.Discard)
	if err != nil {
		return err
	}
	if sum != actual {
		return errors.New("stored object checksum mismatch")
	}
	return nil
}

const saveRecovery = `INSERT INTO core.asset_recovery
 (asset_type,asset_id,deleted_at,original_key,recovery_key,size_bytes,sha256)
 VALUES ($1,$2,$3,$4,$5,$6,$7)
 ON CONFLICT (asset_type,asset_id,deleted_at) DO UPDATE SET
 recovery_key=EXCLUDED.recovery_key, copied_at=now()
 WHERE core.asset_recovery.sha256=EXCLUDED.sha256
 AND core.asset_recovery.original_key=EXCLUDED.original_key
 AND core.asset_recovery.size_bytes=EXCLUDED.size_bytes`

const findRecovery = `SELECT recovery_key,sha256 FROM core.asset_recovery
 WHERE asset_type=$1 AND asset_id=$2 AND deleted_at=$3 AND original_key=$4 AND size_bytes=$5
 FOR SHARE`

// Use the database clock that sets copied_at. Skip records locked by a restore,
// a purge retry, or another cleanup worker. R2 expires the objects separately.
const expiredRecoveryRows = `SELECT recovery_key FROM core.asset_recovery
 WHERE copied_at <= now() - interval '720 hours'
 ORDER BY copied_at LIMIT $1`

func expireRecoveryRecords(ctx context.Context, pool *pgxpool.Pool, limit int, dryRun bool) (int64, error) {
	if dryRun {
		var count int64
		err := pool.QueryRow(ctx, "SELECT count(*) FROM ("+expiredRecoveryRows+") expired", limit).Scan(&count)
		return count, err
	}
	tag, err := pool.Exec(ctx, `WITH expired AS (`+expiredRecoveryRows+` FOR UPDATE SKIP LOCKED)
 DELETE FROM core.asset_recovery r USING expired
 WHERE r.recovery_key=expired.recovery_key`, limit)
	return tag.RowsAffected(), err
}

// Commit the recovery record before DELETE. An interrupted purge can be
// completed or restored even when the original no longer exists.
func purgeAsset(ctx context.Context, pool *pgxpool.Pool, uploads, recovery storage.Store, a assetRow) (bool, error) {
	key, err := objectKey(a.AssetType, a.StorageKey)
	if err != nil {
		return false, err
	}
	exists, err := uploads.Exists(ctx, key)
	if err != nil {
		return false, err
	}
	if exists {
		backup := path.Join(a.AssetType, a.AssetID, uuid.NewString())
		sum, err := copyVerified(ctx, uploads, recovery, key, backup, a.SizeBytes, "")
		if err != nil {
			return false, fmt.Errorf("copy to recovery: %w", err)
		}
		tag, err := pool.Exec(ctx, saveRecovery, a.AssetType, a.AssetID, a.DeletedAt, key, backup, a.SizeBytes, sum)
		if err != nil {
			return false, err
		}
		if tag.RowsAffected() != 1 {
			return false, errors.New("asset changed since previous recovery copy")
		}
	}
	tx, err := pool.Begin(ctx)
	if err != nil {
		return false, err
	}
	defer tx.Rollback(ctx)
	query := lockImageForPurge
	if a.AssetType == assetref.AssetTypeAttachment {
		query = lockAttachmentForPurge
	}
	var locked bool
	err = tx.QueryRow(ctx, query, a.AssetID, a.DeletedAt, a.StorageKey, a.SizeBytes).Scan(&locked)
	if errors.Is(err, pgx.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	if !exists {
		var backup, sum string
		if err = tx.QueryRow(ctx, findRecovery, a.AssetType, a.AssetID, a.DeletedAt, key, a.SizeBytes).Scan(&backup, &sum); err != nil {
			return false, fmt.Errorf("missing original and recovery record: %w", err)
		}
		if err = verify(ctx, recovery, backup, a.SizeBytes, sum); err != nil {
			return false, err
		}
	}
	var live int
	if err = tx.QueryRow(ctx, countLiveRefsForAssetQuery, a.AssetType, a.AssetID).Scan(&live); err != nil {
		return false, err
	}
	if live != 0 {
		return false, nil
	}
	if exists {
		if err = uploads.Delete(ctx, key); err != nil {
			return false, err
		}
	}
	if err = setPurgedAt(ctx, tx, a, time.Now().UTC()); err != nil {
		return false, err
	}
	if err = tx.Commit(ctx); err != nil {
		return false, err
	}
	return true, nil
}

func restoreFile(ctx context.Context, tx pgx.Tx, uploads storage.Store, getRecovery func() (storage.Store, error), kind, id, raw string, size int64, deleted time.Time, purged bool) error {
	key, err := objectKey(kind, raw)
	if err != nil {
		return err
	}
	exists, err := uploads.Exists(ctx, key)
	if err != nil {
		return err
	}
	if exists && !purged {
		return nil
	}
	var backup, sum string
	err = tx.QueryRow(ctx, findRecovery, kind, id, deleted, key, size).Scan(&backup, &sum)
	if errors.Is(err, pgx.ErrNoRows) {
		return errors.New("no recovery copy recorded for this deletion")
	}
	if err != nil {
		return err
	}
	if exists {
		return verify(ctx, uploads, key, size, sum)
	}
	recovery, err := getRecovery()
	if err != nil {
		return err
	}
	_, err = copyVerified(ctx, recovery, uploads, backup, key, size, sum)
	return err
}
