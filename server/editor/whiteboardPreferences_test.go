package editor

import (
	"context"
	"encoding/json"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"

	"github.com/durgakiran/beskar/core"
	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

type preferenceRow func(...any) error

func (row preferenceRow) Scan(dest ...any) error { return row(dest...) }

func TestWhiteboardPreferencesRequest(t *testing.T) {
	actor, space := uuid.New(), uuid.New()
	path := "/space/" + space.String() + "/whiteboard/123/preferences"
	valid := `{"changes":{"snapping":{"showGrid":false},"panel":null},"initial":{"cameras":{"page:default":{"x":42,"y":0,"z":1.75}}}}`
	for _, tc := range []struct {
		name, method, query, body string
		view                      bool
		status                    int
	}{
		{"empty preferences", "GET", actor.String(), "", true, 200},
		{"personal preferences with view access", "PATCH", actor.String(), valid, true, 200},
		{"another account", "PATCH", uuid.NewString(), valid, true, 403},
		{"cannot view", "GET", actor.String(), "", false, 403},
		{"invalid camera", "PATCH", actor.String(), `{"changes":{"cameras":{"page:default":{"x":0,"y":0,"z":0}}}}`, true, 400},
		{"unexpected property", "PATCH", actor.String(), `{"changes":{"otherUser":"id"}}`, true, 400},
		{"nullable bool", "PATCH", actor.String(), `{"changes":{"snapping":{"showGrid":null}}}`, true, 400},
		{"oversized", "PATCH", actor.String(), `{"changes":{}` + strings.Repeat(" ", whiteboardPreferencesMaxBody) + `}`, true, 413},
	} {
		t.Run(tc.name, func(t *testing.T) {
			called := false
			d := whiteboardPreferencesController{
				identity: whiteboardPublishControllerV2{
					user: func(context.Context) (core.UserInfo, error) {
						return core.UserInfo{Id: "subject", AId: actor.String()}, nil
					},
					permission: func(page string, user uuid.UUID, permission string) bool {
						return tc.view && page == "123" && user == actor && permission == "view"
					},
				},
				query: func(_ context.Context, query string, args ...any) pgx.Row {
					called = true
					if args[0] != int64(123) || args[1] != space || args[2] != actor {
						t.Fatalf("unexpected query scope: %v", args)
					}
					return preferenceRow(func(dest ...any) error {
						if tc.method == "PATCH" {
							if query != writeWhiteboardPreferences || len(args) != 5 {
								t.Fatalf("unexpected write: %v", args)
							}
							*dest[0].(*json.RawMessage) = args[3].(json.RawMessage)
						} else if query != readWhiteboardPreferences {
							t.Fatal("unexpected read")
						}
						return nil
					})
				},
			}
			router := chi.NewRouter()
			d.register(router)
			req := httptest.NewRequest(tc.method, path+"?accountId="+tc.query, strings.NewReader(tc.body))
			req.Header.Set("Content-Type", "application/json")
			res := httptest.NewRecorder()
			router.ServeHTTP(res, req)
			if res.Code != tc.status || called != (tc.status == 200) || res.Header().Get("Cache-Control") != "no-store" {
				t.Fatalf("status=%d query=%v body=%s", res.Code, called, res.Body)
			}
			if tc.method == "GET" && tc.status == 200 && !strings.Contains(res.Body.String(), `"data":null`) {
				t.Fatalf("expected an empty preference response, got %s", res.Body)
			}
		})
	}
}

func TestWhiteboardPreferencesPostgres(t *testing.T) {
	dsn := os.Getenv("WHITEBOARD_PREFERENCES_TEST_DSN")
	if dsn == "" {
		t.Skip("set WHITEBOARD_PREFERENCES_TEST_DSN to an empty disposable database")
	}
	ctx := context.Background()
	conn, err := pgx.Connect(ctx, dsn)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close(ctx)
	tx, err := conn.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback(ctx)
	runSQL := func(query string, args ...any) {
		t.Helper()
		if _, err := tx.Exec(ctx, query, args...); err != nil {
			t.Fatal(err)
		}
	}
	runSQL(`CREATE SCHEMA core; CREATE SCHEMA whiteboard;
		CREATE TABLE core.space (id UUID PRIMARY KEY, deleted_at TIMESTAMPTZ);
		CREATE TABLE core.page (id BIGINT PRIMARY KEY, space_id UUID, type TEXT);
		CREATE TABLE core.page_doc_map (page_id BIGINT, doc_id BIGINT);
		CREATE TABLE core.whiteboard_data (doc_id BIGINT);
		CREATE TABLE whiteboard.whiteboard (page_id BIGINT);`)
	changelogDir, err := filepath.Abs("../../db/beskar")
	if err != nil {
		t.Fatal(err)
	}
	migrationDir := t.TempDir()
	migrationFile := filepath.Join(migrationDir, "migration.sql")
	cmd := exec.CommandContext(ctx, "liquibase", "--defaults-file=/dev/null", "--search-path="+changelogDir,
		"--changelog-file=updates/whiteboard_preferences.xml", "--output-file="+migrationFile,
		"--url=offline:postgresql", "update-sql", "-Dapp_user=CURRENT_USER")
	cmd.Dir = migrationDir
	if output, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("generate preferences migration: %v\n%s", err, output)
	}
	migration, err := os.ReadFile(migrationFile)
	if err != nil {
		t.Fatal(err)
	}
	runSQL(string(migration))
	space, otherSpace, actor, otherActor := uuid.New(), uuid.New(), uuid.New(), uuid.New()
	runSQL(`INSERT INTO core.space VALUES ($1, NULL), ($2, NULL)`, space, otherSpace)
	runSQL(`INSERT INTO core.page VALUES (1, $1, 'whiteboard'), (2, $1, 'document'), (3, $1, 'document')`, space)
	runSQL(`INSERT INTO whiteboard.whiteboard VALUES (2)`)

	read := func(page int64, space, actor uuid.UUID) (json.RawMessage, error) {
		var result json.RawMessage
		err := tx.QueryRow(ctx, readWhiteboardPreferences, page, space, actor).Scan(&result)
		return result, err
	}
	write := func(page int64, actor uuid.UUID, changes, initial string) {
		t.Helper()
		var result json.RawMessage
		if err := tx.QueryRow(ctx, writeWhiteboardPreferences, page, space, actor, json.RawMessage(changes), json.RawMessage(initial)).Scan(&result); err != nil {
			t.Fatal(err)
		}
	}
	if saved, err := read(1, space, actor); err != nil || saved != nil {
		t.Fatalf("new board preferences = %s, %v", saved, err)
	}
	write(1, actor, `{"snapping":{"showGrid":false}}`, `{"snapping":{"gridSize":30},"panel":"layers"}`)
	write(1, actor, `{"snapping":{"snapToGrid":true},"panel":null}`, `{"panel":"assets","route":"smart"}`)
	write(2, actor, `{"panel":"assets"}`, `{}`)
	write(1, otherActor, `{"panel":"layers"}`, `{}`)
	saved, err := read(1, space, actor)
	if err != nil {
		t.Fatal(err)
	}
	var result map[string]any
	if json.Unmarshal(saved, &result) != nil ||
		result["panel"] != nil || result["route"] != nil ||
		result["snapping"].(map[string]any)["gridSize"] != float64(30) ||
		result["snapping"].(map[string]any)["showGrid"] != false ||
		result["snapping"].(map[string]any)["snapToGrid"] != true {
		t.Fatalf("unexpected merged preferences: %s", saved)
	}
	for _, tc := range []struct {
		page  int64
		actor uuid.UUID
		panel string
	}{{2, actor, "assets"}, {1, otherActor, "layers"}} {
		saved, err := read(tc.page, space, tc.actor)
		var preferences struct{ Panel string }
		if err != nil || json.Unmarshal(saved, &preferences) != nil || preferences.Panel != tc.panel {
			t.Fatalf("incorrectly scoped preferences: %s, %v", saved, err)
		}
	}
	if _, err = read(1, otherSpace, actor); err != pgx.ErrNoRows {
		t.Fatalf("wrong space: %v", err)
	}
	if _, err = read(3, space, actor); err != pgx.ErrNoRows {
		t.Fatalf("document row: %v", err)
	}
	runSQL(`DELETE FROM core.page WHERE id = 1`)
	var count int
	if err := tx.QueryRow(ctx, `SELECT count(*) FROM whiteboard.user_preferences WHERE page_id = 1`).Scan(&count); err != nil || count != 0 {
		t.Fatalf("preferences survived board deletion: count=%d error=%v", count, err)
	}
}
