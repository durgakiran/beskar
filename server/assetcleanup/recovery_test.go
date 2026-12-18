package assetcleanup

import (
	"context"
	"errors"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/durgakiran/beskar/storage"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
)

func testStore(t *testing.T) storage.Store {
	t.Helper()
	s, err := storage.NewFilesystemStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	return s
}

type brokenStore struct {
	storage.Store
	data string
}

func (s brokenStore) Put(ctx context.Context, k string, _ io.Reader, _ int64, m string) error {
	if s.data == "" {
		return errors.New("upload failed")
	}
	return s.Store.Put(ctx, k, strings.NewReader(s.data), int64(len(s.data)), m)
}

func TestVerifiedCopy(t *testing.T) {
	ctx := t.Context()
	src, dst := testStore(t), testStore(t)
	if err := src.Put(ctx, "original", strings.NewReader("good"), 4, "image/png"); err != nil {
		t.Fatal(err)
	}
	for _, data := range []string{"", "bad", "evil"} {
		if _, err := copyVerified(ctx, src, brokenStore{dst, data}, "original", "backup", 4, ""); err == nil {
			t.Errorf("accepted %q", data)
		}
	}
	sum, err := copyVerified(ctx, src, dst, "original", "backup", 4, "")
	if err != nil {
		t.Fatal(err)
	}
	if _, err = copyVerified(ctx, dst, src, "backup", "restored", 4, "wrong"); err == nil {
		t.Fatal("accepted wrong digest")
	}
	if ok, _ := src.Exists(ctx, "restored"); ok {
		t.Fatal("wrote corrupt file")
	}
	if _, err = copyVerified(ctx, dst, src, "backup", "restored", 4, sum); err != nil {
		t.Fatal(err)
	}
}

// Only use a disposable, empty database. CREATE SCHEMA fails if core exists.
func TestRecoveryPostgres(t *testing.T) {
	url := os.Getenv("BESKAR_RECOVERY_TEST_DSN")
	if url == "" {
		t.Skip("set BESKAR_RECOVERY_TEST_DSN to an empty test database")
	}
	ctx := t.Context()
	t.Setenv("QUOTA_SYSTEM_ENABLED", "false")
	pool, err := pgxpool.New(ctx, url)
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	runSQL := func(q string, args ...any) {
		t.Helper()
		if _, err := pool.Exec(ctx, q, args...); err != nil {
			t.Fatal(err)
		}
	}
	runSQL("CREATE SCHEMA core")
	defer pool.Exec(context.Background(), "DROP SCHEMA core CASCADE")
	runSQL(`CREATE TABLE core.space(id uuid,deleted_at timestamptz);
 CREATE TABLE core.page(id bigint,space_id uuid);
 INSERT INTO core.space VALUES(gen_random_uuid(),NULL);
 INSERT INTO core.page SELECT 1,id FROM core.space;
 CREATE TABLE core.asset_reference_coverage(page_id bigint, cleanup_eligible boolean);
 INSERT INTO core.asset_reference_coverage VALUES(1,true);
 CREATE TABLE core.asset_reference(asset_type text,asset_id text);
 CREATE TABLE core.attachment(id uuid PRIMARY KEY,page_id bigint,file_size bigint,storage_path text,deleted_at timestamptz,orphaned_at timestamptz,purged_at timestamptz);
 CREATE TABLE core.image_asset(LIKE core.attachment);
 ALTER TABLE core.image_asset RENAME COLUMN storage_path TO storage_key`)
	// Generate the PostgreSQL DDL from the real changelog in an isolated directory.
	updates, err := filepath.Abs("../../db/beskar/updates")
	if err != nil {
		t.Fatal(err)
	}
	dir := t.TempDir()
	cmd := exec.CommandContext(ctx, "liquibase", "--search-path="+updates, "--changelog-file=asset_recovery.xml", "--url=offline:postgresql", "--output-file=migration.sql", "update-sql")
	cmd.Dir = dir
	if output, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("generate recovery migration: %v: %s", err, output)
	}
	data, err := os.ReadFile(filepath.Join(dir, "migration.sql"))
	if err != nil {
		t.Fatal(err)
	}
	runSQL(string(data))
	for _, values := range []string{"'other',1,repeat('a',64)", "'image',-1,repeat('a',64)", "'image',1,'short'"} {
		_, err := pool.Exec(ctx, "INSERT INTO core.asset_recovery (asset_type,size_bytes,sha256,asset_id,deleted_at,original_key,recovery_key) VALUES ("+values+",gen_random_uuid(),now(),'original','copy')")
		var pgErr *pgconn.PgError
		if !errors.As(err, &pgErr) || pgErr.Code != "23514" {
			t.Fatalf("expected check violation for %s, got %v", values, err)
		}
	}
	for _, kind := range []string{"attachment", "image"} {
		t.Run(kind, func(t *testing.T) {
			uploads, recovery := testStore(t), testStore(t)
			table, key := "core.attachment", "attachments/a"
			if kind == "image" {
				table, key = "core.image_asset", "images/a"
			}
			deleted := time.Now().UTC().Add(-9 * 24 * time.Hour).Truncate(time.Microsecond)
			a := assetRow{AssetID: uuid.NewString(), AssetType: kind, StorageKey: key, SizeBytes: 4, DeletedAt: &deleted}
			runSQL("INSERT INTO "+table+" VALUES($1,1,4,$2,$3,$3,NULL)", a.AssetID, key, deleted)
			if err := uploads.Put(ctx, key, strings.NewReader("good"), 4, "image/png"); err != nil {
				t.Fatal(err)
			}
			for _, data := range []string{"", "bad", "evil"} {
				if ok, err := purgeAsset(ctx, pool, uploads, brokenStore{recovery, data}, a); ok || err == nil {
					t.Fatal("unsafe purge")
				}
			}
			runSQL("UPDATE core.asset_reference_coverage SET cleanup_eligible=false")
			if ok, err := purgeAsset(ctx, pool, uploads, recovery, a); ok || err != nil {
				t.Fatal("unindexed page", err)
			}
			runSQL("UPDATE core.asset_reference_coverage SET cleanup_eligible=true")
			runSQL("INSERT INTO core.asset_reference VALUES($1,$2)", kind, a.AssetID)
			if ok, err := purgeAsset(ctx, pool, uploads, recovery, a); ok || err != nil {
				t.Fatal("live asset", err)
			}
			if ok, _ := uploads.Exists(ctx, key); !ok {
				t.Fatal("lost original")
			}
			runSQL("DELETE FROM core.asset_reference")
			if ok, err := purgeAsset(ctx, pool, uploads, recovery, a); !ok || err != nil {
				t.Fatal("purge", err)
			}
			if ok, _ := uploads.Exists(ctx, key); ok {
				t.Fatal("original remains")
			}
			// Simulate loss of the transaction after object deletion.
			runSQL("UPDATE " + table + " SET purged_at=NULL")
			if ok, err := purgeAsset(ctx, pool, uploads, recovery, a); !ok || err != nil {
				t.Fatal("retry", err)
			}
			restore := func(s storage.Store) (RestoreResult, error) {
				return restoreAsset(ctx, pool, uploads, func() (storage.Store, error) { return s, nil }, kind, a.AssetID)
			}
			if _, err := restore(testStore(t)); err == nil {
				t.Fatal("accepted expired recovery object")
			}
			result, err := restore(recovery)
			if err != nil || !result.WasRestored || result.BytesRestored != 4 {
				t.Fatal(result, err)
			}
			if ok, err := purgeAsset(ctx, pool, uploads, recovery, a); ok || err != nil {
				t.Fatal("stale purge", err)
			}
			if ok, _ := uploads.Exists(ctx, key); !ok {
				t.Fatal("restore failed")
			}
			if result, err = restore(recovery); err != nil || result.WasRestored {
				t.Fatal("duplicate restore", err)
			}
		})
	}
	t.Run("record expiry", func(t *testing.T) {
		ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
		defer cancel()
		runSQL(`INSERT INTO core.asset_recovery
 (asset_type,asset_id,deleted_at,original_key,recovery_key,size_bytes,sha256,copied_at)
 SELECT 'image',gen_random_uuid(),now()-interval '60 days','original',key,4,repeat('a',64),now()-age
 FROM (VALUES ('locked',interval '32 days'), ('old',interval '31 days'),
 ('boundary',interval '720 hours'), ('recent',interval '719 hours')) AS copies(key,age)`)
		check := func(limit int, dry bool, want int64) {
			t.Helper()
			got, err := expireRecoveryRecords(ctx, pool, limit, dry)
			if err != nil || got != want {
				t.Fatalf("limit=%d dry=%v got %d, want %d: %v", limit, dry, got, want, err)
			}
		}
		present := func(key string, want bool) {
			t.Helper()
			var found bool
			if err := pool.QueryRow(ctx, "SELECT EXISTS(SELECT FROM core.asset_recovery WHERE recovery_key=$1)", key).Scan(&found); err != nil || found != want {
				t.Fatalf("key=%s exists=%v want=%v err=%v", key, found, want, err)
			}
		}
		check(10, true, 3)
		tx, err := pool.Begin(ctx)
		if err != nil {
			t.Fatal(err)
		}
		defer tx.Rollback(ctx)
		if _, err = tx.Exec(ctx, "SELECT recovery_key FROM core.asset_recovery WHERE recovery_key='locked' FOR SHARE"); err != nil {
			t.Fatal(err)
		}
		check(1, false, 1)
		present("locked", true)
		present("old", false)
		present("boundary", true)
		check(10, false, 1)
		present("boundary", false)
		if err = tx.Commit(ctx); err != nil {
			t.Fatal(err)
		}
		check(10, false, 1)
		check(10, false, 0)
		present("locked", false)
		present("recent", true)
	})
}
