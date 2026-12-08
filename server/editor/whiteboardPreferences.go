package editor

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"mime"
	"net/http"
	"net/url"
	"strings"
	"unicode"

	"github.com/durgakiran/beskar/core"
	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
)

const whiteboardPreferencesPath = "/space/{spaceId}/whiteboard/{pageId}/preferences"
const whiteboardPreferencesMaxBody = 48 * 1024

// Preferences belong to the shared page across v1, v2, and draft restores.
const whiteboardPreferencesBoard = `
	SELECT p.id FROM core.page p JOIN core.space s ON s.id = p.space_id
	WHERE p.id = $1 AND p.space_id = $2 AND s.deleted_at IS NULL
	AND (p.type = 'whiteboard'
		OR EXISTS (SELECT 1 FROM whiteboard.whiteboard w WHERE w.page_id = p.id)
		OR EXISTS (SELECT 1 FROM core.page_doc_map d
			JOIN core.whiteboard_data wd ON wd.doc_id = d.doc_id WHERE d.page_id = p.id))`

const readWhiteboardPreferences = `
	SELECT pref.preferences FROM (` + whiteboardPreferencesBoard + `) board
	LEFT JOIN whiteboard.user_preferences pref ON pref.page_id = board.id AND pref.actor_id = $3`

// Merge at the row lock so changes to different settings or cameras made on
// different devices survive concurrent writes. Initial data applies on insert.
func mergeWhiteboardPreferencesSQL(base, patch string) string {
	return fmt.Sprintf(`(%[1]s || %[2]s || COALESCE((
		SELECT jsonb_object_agg(field, (%[1]s -> field) || (%[2]s -> field))
		FROM unnest(ARRAY['snapping', 'cameras', 'creationStyles']) AS fields(field)
		WHERE %[1]s ? field AND %[2]s ? field
	), '{}'::jsonb))`, base, patch)
}

var writeWhiteboardPreferences = `
	INSERT INTO whiteboard.user_preferences AS stored (page_id, actor_id, preferences)
	SELECT board.id, $3, ` + mergeWhiteboardPreferencesSQL("$5::jsonb", "$4::jsonb") + `
	FROM (` + whiteboardPreferencesBoard + `) board
	ON CONFLICT (page_id, actor_id) DO UPDATE
	SET preferences = ` + mergeWhiteboardPreferencesSQL("stored.preferences", "$4::jsonb") + `,
		updated_at = now()
	RETURNING preferences`

func queryWhiteboardPreferences(ctx context.Context, sql string, args ...any) pgx.Row {
	return core.GetPool().QueryRow(ctx, sql, args...)
}

type whiteboardPreferencesController struct {
	identity whiteboardPublishControllerV2
	query    func(context.Context, string, ...any) pgx.Row
}

func (d whiteboardPreferencesController) register(r chi.Router) {
	r.Get(whiteboardPreferencesPath, d.handle)
	r.Patch(whiteboardPreferencesPath, d.handle)
}

func (d whiteboardPreferencesController) handle(w http.ResponseWriter, r *http.Request) {
	in, ok := d.identity.boardIdentity(w, r, "view")
	if !ok {
		return
	}
	query, queryErr := url.ParseQuery(r.URL.RawQuery)
	accounts := query["accountId"]
	if queryErr != nil || len(query) != 1 || len(accounts) != 1 {
		whiteboardV2Error(w, r, 400, "INVALID_REQUEST", "One accountId is required.")
		return
	}
	account, err := uuid.Parse(accounts[0])
	if err != nil || account != in.ActorID {
		whiteboardV2Error(w, r, 403, "WHITEBOARD_ACCOUNT_MISMATCH", "The account has changed.")
		return
	}

	statement := readWhiteboardPreferences
	args := []any{in.PageID, in.SpaceID, in.ActorID}
	if r.Method == http.MethodPatch {
		media, _, err := mime.ParseMediaType(r.Header.Get("Content-Type"))
		if err != nil || media != "application/json" {
			whiteboardV2Error(w, r, 415, "UNSUPPORTED_MEDIA_TYPE", "Content-Type must be application/json.")
			return
		}
		body, err := decodeWhiteboardPreferences(r.Body, w, r)
		if err != nil {
			return
		}
		statement = writeWhiteboardPreferences
		args = append(args, body.Changes, body.Initial)
	}

	var saved json.RawMessage
	err = d.query(r.Context(), statement, args...).Scan(&saved)
	var dbErr *pgconn.PgError
	switch {
	case errors.Is(err, pgx.ErrNoRows):
		whiteboardV2Error(w, r, 404, "WHITEBOARD_NOT_FOUND", "Whiteboard was not found.")
	case errors.As(err, &dbErr) && dbErr.ConstraintName == "whiteboard_user_preferences_size_ck":
		whiteboardV2Error(w, r, 413, "REQUEST_TOO_LARGE", "Saved whiteboard preferences exceed 64 KiB.")
	case err != nil:
		logWhiteboardV2Error("whiteboard preferences request failed", err)
		whiteboardV2Error(w, r, 500, "WHITEBOARD_PREFERENCES_FAILED", "Whiteboard preferences are unavailable.")
	default:
		core.SendSuccessResponse(w, r, 200, saved)
	}
}

type whiteboardPreferencesPatch struct {
	Changes json.RawMessage `json:"changes"`
	Initial json.RawMessage `json:"initial"`
}

func decodeWhiteboardPreferences(reader io.ReadCloser, w http.ResponseWriter, r *http.Request) (whiteboardPreferencesPatch, error) {
	var body whiteboardPreferencesPatch
	decoder := json.NewDecoder(http.MaxBytesReader(w, reader, whiteboardPreferencesMaxBody))
	decoder.DisallowUnknownFields()
	err := decoder.Decode(&body)
	if err == nil {
		if err = decoder.Decode(new(any)); err == io.EOF {
			err = nil
		} else if err == nil {
			err = errors.New("unexpected trailing JSON")
		}
	}
	if len(body.Initial) == 0 {
		body.Initial = json.RawMessage("{}")
	}
	if err == nil && (!validWhiteboardPreferences(body.Changes) || !validWhiteboardPreferences(body.Initial)) {
		err = errors.New("invalid preferences")
	}
	if err != nil {
		var large *http.MaxBytesError
		if errors.As(err, &large) {
			whiteboardV2Error(w, r, 413, "REQUEST_TOO_LARGE", "Whiteboard preferences exceed 48 KiB.")
		} else {
			whiteboardV2Error(w, r, 400, "INVALID_REQUEST", "Invalid whiteboard preferences.")
		}
	}
	return body, err
}

func preferencesObject(raw json.RawMessage) map[string]json.RawMessage {
	var value map[string]json.RawMessage
	if json.Unmarshal(raw, &value) == nil {
		return value
	}
	return nil
}

func validWhiteboardPreferences(raw json.RawMessage) bool {
	fields := preferencesObject(raw)
	if fields == nil {
		return false
	}
	for key, field := range fields {
		var valid bool
		switch key {
		case "snapping":
			valid = validPreferenceFields(field, validSnapPreference)
		case "cameras":
			valid = validPreferenceFields(field, func(page string, camera json.RawMessage) bool {
				fields := preferencesObject(camera)
				return validPreferencePageID(page) && len(fields) == 3 && preferenceNumber(fields["x"], -1e15, 1e15) &&
					preferenceNumber(fields["y"], -1e15, 1e15) && preferenceNumber(fields["z"], 0.1, 8)
			})
		case "creationStyles":
			valid = validPreferenceFields(field, validCreationPreference)
		case "pageId":
			var page string
			valid = json.Unmarshal(field, &page) == nil && validPreferencePageID(page)
		case "route":
			valid = preferenceEnum(field, "curve", "ortho", "smart")
		case "arrowheadStart", "arrowheadEnd":
			valid = preferenceEnum(field, "none", "arrow")
		case "eraser":
			valid = preferenceEnum(field, "eraser", "whole-stroke-eraser", "partial-eraser", "area-eraser")
		case "shape":
			valid = preferenceEnum(field, "box", "ellipse", "triangle", "diamond", "hexagon", "star", "rounded-rect", "parallelogram", "chevron", "document", "cylinder", "note", "callout", "line")
		case "panel":
			valid = bytes.Equal(field, []byte("null")) || preferenceEnum(field, "layers", "assets")
		}
		if !valid {
			return false
		}
	}
	return true
}

func validPreferenceFields(raw json.RawMessage, validate func(string, json.RawMessage) bool) bool {
	fields := preferencesObject(raw)
	if fields == nil {
		return false
	}
	for key, value := range fields {
		if !validate(key, value) {
			return false
		}
	}
	return true
}

func validPreferencePageID(value string) bool {
	return len(value) > len("page:") && len(value) <= 255 && strings.HasPrefix(value, "page:") &&
		strings.IndexFunc(value, unicode.IsControl) == -1
}

func preferenceNumber(raw json.RawMessage, min, max float64) bool {
	var value *float64
	return json.Unmarshal(raw, &value) == nil && value != nil && *value >= min && *value <= max
}

func preferenceEnum(raw json.RawMessage, values ...string) bool {
	var value string
	if json.Unmarshal(raw, &value) != nil {
		return false
	}
	for _, candidate := range values {
		if value == candidate {
			return true
		}
	}
	return false
}

func preferenceBool(raw json.RawMessage) bool {
	return bytes.Equal(raw, []byte("true")) || bytes.Equal(raw, []byte("false"))
}

func validSnapPreference(key string, raw json.RawMessage) bool {
	switch key {
	case "showGrid", "snapToGrid", "snapToObjects", "snapToGaps":
		return preferenceBool(raw)
	case "gridSize":
		return preferenceNumber(raw, 2, 1e15)
	case "tolerancePx":
		return preferenceNumber(raw, 0, 1e15)
	default:
		return false
	}
}

func validCreationPreference(key string, raw json.RawMessage) bool {
	switch key {
	case "pressureSensitive":
		return preferenceBool(raw)
	case "font", "fontSize", "fillStyle", "strokeStyle", "strokeWidth", "pencilStrokeWidth",
		"pencilColor", "highlighterStrokeWidth", "highlighterColor":
		// The drawing engine owns the style token catalog.
		var value string
		return json.Unmarshal(raw, &value) == nil && len(value) > 0 && len(value) <= 64 &&
			strings.IndexFunc(value, unicode.IsControl) == -1
	default:
		return false
	}
}
