package store

import (
	"database/sql"
	"testing"

	_ "modernc.org/sqlite"
)

func TestInsertDownloadingModel(t *testing.T) {
	db := newModelStoreTestDB(t)
	model := ModelRecord{
		ID: "model-1", RepoID: "owner/repo", Revision: "main",
		Family: "test", Format: "hf-checkpoint", Status: Downloading,
	}
	if err := NewModel(db).InsertDownloadingModel(model); err != nil {
		t.Fatalf("insert downloading model: %v", err)
	}

	var repoID, localPath, checksum, status string
	if err := db.QueryRow(
		`SELECT repo_id, local_path, checksum, status FROM models WHERE id = ?`,
		model.ID,
	).Scan(&repoID, &localPath, &checksum, &status); err != nil {
		t.Fatal(err)
	}
	if repoID != model.RepoID || localPath != model.LocalPath || checksum != model.Checksum || status != string(Downloading) {
		t.Fatalf("unexpected stored record: repo=%q path=%q checksum=%q status=%q", repoID, localPath, checksum, status)
	}
}

func TestDeleteModelRecord(t *testing.T) {
	db := newModelStoreTestDB(t)
	_, err := db.Exec(`INSERT INTO models (id, repo_id, family, format, local_path, status)
		VALUES ('model-1', 'owner/repo', 'test', 'hf', '', 'ready')`)
	if err != nil {
		t.Fatal(err)
	}

	modelStore := NewModel(db)
	if err := modelStore.DeleteModelRecord("model-1"); err != nil {
		t.Fatalf("delete model record: %v", err)
	}
	if _, err := modelStore.GetModelRecord("model-1"); err != sql.ErrNoRows {
		t.Fatalf("expected deleted model to be absent, got %v", err)
	}
	if err := modelStore.DeleteModelRecord("missing"); err != sql.ErrNoRows {
		t.Fatalf("expected missing model error, got %v", err)
	}
}

func TestFailInterruptedDownloads(t *testing.T) {
	db := newModelStoreTestDB(t)
	_, err := db.Exec(`INSERT INTO models (id, repo_id, family, format, local_path, status) VALUES
		('downloading', 'owner/a', 'test', 'hf', '', 'downloading'),
		('cancelling', 'owner/b', 'test', 'hf', '', 'cancelling'),
		('ready', 'owner/c', 'test', 'hf', '', 'ready')`)
	if err != nil {
		t.Fatal(err)
	}

	modelStore := NewModel(db)
	if err := modelStore.FailInterruptedDownloads(); err != nil {
		t.Fatalf("fail interrupted downloads: %v", err)
	}
	for id, expected := range map[string]Status{
		"downloading": Failed,
		"cancelling":  Failed,
		"ready":       Ready,
	} {
		model, err := modelStore.GetModelRecord(id)
		if err != nil {
			t.Fatal(err)
		}
		if model.Status != expected {
			t.Errorf("%s status = %q, want %q", id, model.Status, expected)
		}
	}
}

func newModelStoreTestDB(t *testing.T) *sql.DB {
	t.Helper()
	db, err := sql.Open("sqlite", ":memory:")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close() })

	_, err = db.Exec(`CREATE TABLE models (
		id TEXT PRIMARY KEY,
		repo_id TEXT NOT NULL,
		revision TEXT,
		family TEXT NOT NULL,
		format TEXT NOT NULL,
		local_path TEXT NOT NULL,
		checksum TEXT,
		status TEXT NOT NULL
	)`)
	if err != nil {
		t.Fatal(err)
	}
	return db
}
