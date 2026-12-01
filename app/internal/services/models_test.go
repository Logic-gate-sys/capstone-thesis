package services

import (
	"database/sql"
	"errors"
	"os"
	"path/filepath"
	"testing"

	"app/internal/store"
	"app/internal/workers"
	_ "modernc.org/sqlite"
)

func TestStartModelDownloadPersistsAndQueuesJob(t *testing.T) {
	db, err := sql.Open("sqlite", ":memory:")
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()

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

	service := newTestModelService(t, db, t.TempDir())
	result, err := service.StartModelDownload("owner/repo", "main", "test")
	if err != nil {
		t.Fatalf("start model download: %v", err)
	}
	if result["job_id"] == "" {
		t.Fatal("expected a queued job ID")
	}

	models, err := service.ListModels()
	if err != nil {
		t.Fatalf("list models: %v", err)
	}
	if len(models) != 1 || models[0].RepoID != "owner/repo" ||
		models[0].Status != store.Downloading || models[0].JobID != result["job_id"] {
		t.Fatalf("unexpected model records: %+v", models)
	}
}

func TestCancelAndDeleteModelSynchronizesLifecycle(t *testing.T) {
	db := newModelTestDB(t)
	modelRoot := t.TempDir()
	service := newTestModelService(t, db, modelRoot)
	result, err := service.StartModelDownload("owner/repo", "main", "test")
	if err != nil {
		t.Fatal(err)
	}
	model := result["model"].(store.ModelRecord)
	jobID := result["job_id"].(string)

	if err := service.CancelModelDownload(model.ID); err != nil {
		t.Fatalf("cancel model download: %v", err)
	}
	if got := len(service.worker.Jobs()); got != 2 {
		t.Fatalf("queued jobs = %d, want download and cancellation", got)
	}
	if err := service.DeleteModel(model.ID); err == nil {
		t.Fatal("expected active model deletion to be rejected")
	}

	if err := service.ApplyWorkerEvent("complete", jobID, workers.RawEvent{"status": "cancelled"}); err != nil {
		t.Fatal(err)
	}
	model, err = service.modelStore.GetModelRecord(model.ID)
	if err != nil {
		t.Fatal(err)
	}
	if model.Status != store.Cancelled {
		t.Fatalf("model status = %q, want cancelled", model.Status)
	}

	modelPath := filepath.Join(modelRoot, "models", model.ID)
	if err := os.MkdirAll(modelPath, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(modelPath, "partial.bin"), []byte("partial"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := service.DeleteModel(model.ID); err != nil {
		t.Fatalf("delete cancelled model: %v", err)
	}
	if _, err := os.Stat(modelPath); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("model files still exist after deletion: %v", err)
	}
	if _, err := service.modelStore.GetModelRecord(model.ID); !errors.Is(err, sql.ErrNoRows) {
		t.Fatalf("model record still exists after deletion: %v", err)
	}
}

func TestDeleteModelRejectsPathsOutsideManagedDirectory(t *testing.T) {
	db := newModelTestDB(t)
	modelRoot := t.TempDir()
	service := newTestModelService(t, db, modelRoot)
	result, err := service.StartModelDownload("owner/repo", "main", "test")
	if err != nil {
		t.Fatal(err)
	}
	model := result["model"].(store.ModelRecord)
	jobID := result["job_id"].(string)
	outsidePath := filepath.Join(t.TempDir(), "outside.bin")
	if err := os.WriteFile(outsidePath, []byte("keep"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := service.modelStore.SetModelArtifact(model.ID, outsidePath, ""); err != nil {
		t.Fatal(err)
	}
	if err := service.ApplyWorkerEvent("complete", jobID, workers.RawEvent{"status": "success"}); err != nil {
		t.Fatal(err)
	}

	if err := service.DeleteModel(model.ID); err == nil {
		t.Fatal("expected deletion outside the models directory to be rejected")
	}
	if _, err := os.Stat(outsidePath); err != nil {
		t.Fatalf("external file was removed: %v", err)
	}
}

func newTestModelService(t *testing.T, db *sql.DB, modelRoot string) *ModelService {
	t.Helper()
	return NewModelService(store.NewModel(db), workers.NewWorker(t.TempDir()), modelRoot)
}

func newModelTestDB(t *testing.T) *sql.DB {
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
