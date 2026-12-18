package assetcleanup

import (
	"context"
	"fmt"
	"time"

	"github.com/durgakiran/beskar/assetref"
	"github.com/durgakiran/beskar/core"
	"github.com/durgakiran/beskar/quota"
	"github.com/durgakiran/beskar/storage"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"
)

func RestoreAsset(ctx context.Context, assetType string, assetID string) (RestoreResult, error) {
	uploads, err := storage.RuntimeStore(ctx)
	if err != nil {
		return RestoreResult{}, err
	}
	return restoreAsset(ctx, core.GetPool(), uploads, storage.RecoveryStore, assetType, assetID)
}

func restoreAsset(ctx context.Context, pool *pgxpool.Pool, uploads storage.Store, getRecovery func() (storage.Store, error), assetType, assetID string) (RestoreResult, error) {
	tx, err := pool.Begin(ctx)
	if err != nil {
		return RestoreResult{}, err
	}
	defer tx.Rollback(ctx)

	var (
		raw       string
		result    RestoreResult
		pageID    int64
		spaceID   uuid.UUID
		sizeBytes int64
		deletedAt *time.Time
		purgedAt  *time.Time
	)

	switch assetType {
	case assetref.AssetTypeAttachment:
		err = tx.QueryRow(ctx, getAttachmentForRestoreQuery, assetID).Scan(&result.AssetID, &pageID, &spaceID, &sizeBytes, &deletedAt, &purgedAt, &raw)
	case assetref.AssetTypeImage:
		err = tx.QueryRow(ctx, getImageForRestoreQuery, assetID).Scan(&result.AssetID, &pageID, &spaceID, &sizeBytes, &deletedAt, &purgedAt, &raw)
	default:
		return RestoreResult{}, fmt.Errorf("unsupported asset type: %s", assetType)
	}
	if err != nil {
		return RestoreResult{}, err
	}

	result.AssetType = assetType
	result.PageID = pageID
	result.SpaceID = spaceID

	if deletedAt == nil {
		return result, nil
	}
	if err = restoreFile(ctx, tx, uploads, getRecovery, assetType, assetID, raw, sizeBytes, *deletedAt, purgedAt != nil); err != nil {
		return result, err
	}

	switch assetType {
	case assetref.AssetTypeAttachment:
		_, err = tx.Exec(ctx, restoreAttachmentQuery, assetID)
	case assetref.AssetTypeImage:
		_, err = tx.Exec(ctx, restoreImageQuery, assetID)
	}
	if err != nil {
		return RestoreResult{}, err
	}

	if err := quota.ApplyStorageUsageDeltaTx(ctx, tx, spaceID, sizeBytes, "cleanup_restore", assetType+"_cleanup", assetID, map[string]any{
		"pageId":    pageID,
		"assetType": assetType,
		"assetId":   assetID,
	}); err != nil {
		return RestoreResult{}, err
	}

	result.BytesRestored = sizeBytes
	result.WasRestored = true
	if err := tx.Commit(ctx); err != nil {
		return RestoreResult{}, err
	}
	return result, nil
}
