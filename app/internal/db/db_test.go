package db

import (
	"os"
	"path/filepath"
	"testing"

	_ "modernc.org/sqlite"
)

func TestOpenSQLiteDBCreatesDatasetSchema(t *testing.T) {
	pipelineDir := filepath.Join(t.TempDir(), "pipeline")
	if err := os.MkdirAll(pipelineDir, 0o755); err != nil {
		t.Fatal(err)
	}

	database, err := OpenSQLiteDB(pipelineDir)
	if err != nil {
		t.Fatalf("open database: %v", err)
	}
	defer database.Close()

	var tableCount int
	err = database.QueryRow(`
		SELECT COUNT(*) FROM sqlite_master
		WHERE type = 'table' AND name IN ('datasets', 'dataset_versions', 'experiments')
	`).Scan(&tableCount)
	if err != nil {
		t.Fatal(err)
	}
	if tableCount != 3 {
		t.Fatalf("found %d dataset tables, want all 3", tableCount)
	}
}
