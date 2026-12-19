package db

import (
	"os"
	"path/filepath"
	"testing"

	_ "modernc.org/sqlite"
)

func TestOpenSQLiteDBCreatesWorkbenchSchema(t *testing.T) {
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
		WHERE type = 'table' AND name IN ('models', 'datasets', 'dataset_versions', 'experiments', 'experiment_runs', 'experiment_artifacts')
	`).Scan(&tableCount)
	if err != nil {
		t.Fatal(err)
	}
	if tableCount != 6 {
		t.Fatalf("found %d workbench tables, want all 6", tableCount)
	}
}
