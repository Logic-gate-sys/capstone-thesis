package services

import (
	"database/sql"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"app/internal/store"
	"app/internal/workers"

	_ "modernc.org/sqlite"
)

func TestDatasetRegistrationValidationAndRefresh(t *testing.T) {
	datasetStore := newDatasetServiceTestStore(t)
	service := NewDatasetService(datasetStore, workers.NewWorker(""), t.TempDir())

	dataset, err := service.RegisterDataset(DatasetRegistration{
		Name: "Wound images", CaseName: "wound-triage",
		SourceType: store.HuggingFace, SourceURI: "owner/wounds", Revision: "main",
	})
	if err != nil {
		t.Fatalf("register dataset: %v", err)
	}
	if len(dataset.Versions) != 1 {
		t.Fatalf("registered dataset versions = %#v", dataset.Versions)
	}
	version := dataset.Versions[0]
	if version.ValidationState != store.DatasetValidating || version.JobID == "" {
		t.Fatalf("unexpected initial version state: %#v", version)
	}
	if _, err := service.RefreshDataset(dataset.ID); err == nil {
		t.Fatal("expected refreshing a validating dataset to be rejected")
	}

	metadata := map[string]any{
		"record_count": 2,
		"labels":       []map[string]any{{"name": "healthy", "count": 2}},
		"splits":       []map[string]any{{"name": "train", "count": 2}},
		"image_column": "image", "label_column": "label",
		"fingerprint": "fingerprint-1",
	}
	if err := service.ApplyWorkerEvent("complete", version.JobID, workers.RawEvent{
		"status": "success", "source_revision": "commit-1", "metadata": metadata,
	}); err != nil {
		t.Fatalf("apply validation completion: %v", err)
	}
	_, readyVersion, err := datasetStore.GetDatasetVersion(version.ID)
	if err != nil {
		t.Fatal(err)
	}
	if readyVersion.ValidationState != store.DatasetReady || readyVersion.SourceRevision != "commit-1" {
		t.Fatalf("unexpected completed version: %#v", readyVersion)
	}

	refreshed, err := service.RefreshDataset(dataset.ID)
	if err != nil {
		t.Fatalf("refresh dataset: %v", err)
	}
	if refreshed.Label != "v2" || refreshed.SourceRevision != "main" ||
		refreshed.Config.Revision != "main" || refreshed.JobID == "" {
		t.Fatalf("unexpected refreshed version: %#v", refreshed)
	}

	if err := service.ApplyWorkerEvent("complete", refreshed.JobID, workers.RawEvent{
		"status": "success", "metadata": metadata,
	}); err != nil {
		t.Fatalf("apply validation completion without revision: %v", err)
	}
	_, failedVersion, err := datasetStore.GetDatasetVersion(refreshed.ID)
	if err != nil {
		t.Fatal(err)
	}
	if failedVersion.ValidationState != store.DatasetFailed ||
		failedVersion.ValidationError != "Dataset validation returned no source revision." {
		t.Fatalf("missing source revision did not fail validation: %#v", failedVersion)
	}
}

func TestExperimentRequiresMatchingValidatedDatasetConfiguration(t *testing.T) {
	datasetStore := newDatasetServiceTestStore(t)
	dataset := store.DatasetRecord{
		ID: "dataset-1", Name: "Wound images", CaseName: "wound-triage",
		SourceType: store.LocalImageFolder, SourceURI: "/data/wounds",
	}
	version := store.DatasetVersion{
		ID: "version-1", DatasetID: dataset.ID, Label: "v1",
		SourceRevision: "local", ValidationState: store.DatasetReady,
		Metadata: store.DatasetMetadata{
			RecordCount: 2,
			Labels:      []store.DatasetLabel{{Name: "healthy", Count: 2}},
			Fingerprint: "fingerprint-1",
		},
	}
	if err := datasetStore.CreateDataset(dataset, version); err != nil {
		t.Fatal(err)
	}

	service := NewExperimentService(datasetStore, nil, nil, "")
	request := CreateExperimentRequest{
		Name: "Baseline", CaseName: "wound-triage", DatasetVersionID: version.ID,
		Config: store.ExperimentConfig{
			SplitPolicy: "stratified", TrainRatio: 0.7,
			ValidationRatio: 0.15, TestRatio: 0.15, Seed: 42,
			LabelMapping: map[string]string{"healthy": "healthy"},
		},
	}
	if _, err := service.CreateExperiment(request); err != nil {
		t.Fatalf("create stratified experiment: %v", err)
	}
	experiments, err := service.ListExperiments()
	if err != nil {
		t.Fatal(err)
	}
	if len(experiments) != 1 || experiments[0].Config.ResizeWidth != 224 ||
		experiments[0].Config.ResizeHeight != 224 {
		t.Fatalf("unexpected saved experiment: %#v", experiments)
	}

	request.CaseName = "other-case"
	if _, err := service.CreateExperiment(request); err == nil {
		t.Fatal("expected case mismatch to be rejected")
	}
	request.CaseName = "wound-triage"
	request.Config.TestRatio = 0.2
	if _, err := service.CreateExperiment(request); err == nil {
		t.Fatal("expected invalid split ratios to be rejected")
	}
}

func TestPrepareDatasetPersistsRunProgressAndArtifacts(t *testing.T) {
	db := newDatasetServiceTestDB(t)
	datasetStore := store.NewDataset(db)
	dataset := store.DatasetRecord{
		ID: "dataset-run", Name: "Wound images", CaseName: "wound-triage",
		SourceType: store.LocalImageFolder, SourceURI: "/data/wounds",
	}
	version := store.DatasetVersion{
		ID: "version-run", DatasetID: dataset.ID, Label: "v1",
		SourceRevision: "local", Fingerprint: "fingerprint-run", ValidationState: store.DatasetReady,
		Config: store.DatasetSourceConfig{ImageColumn: "image", LabelColumn: "label", SplitColumn: "split"},
		Metadata: store.DatasetMetadata{
			RecordCount: 2,
			Labels: []store.DatasetLabel{{Name: "healthy", Count: 2}},
			Splits: []store.DatasetSplit{{Name: "train", Count: 2}},
			Fingerprint: "fingerprint-run",
		},
	}
	if err := datasetStore.CreateDataset(dataset, version); err != nil {
		t.Fatal(err)
	}
	runStore := store.NewRunStore(db)
	service := NewExperimentService(datasetStore, runStore, workers.NewWorker(""), t.TempDir())
	experiment, err := service.CreateExperiment(CreateExperimentRequest{
		Name: "Baseline preparation", CaseName: dataset.CaseName, DatasetVersionID: version.ID,
		Config: store.ExperimentConfig{
			SplitPolicy: "native", LabelMapping: map[string]string{"healthy": "healthy"},
			ResizeWidth: 224, ResizeHeight: 224,
		},
	})
	if err != nil {
		t.Fatal(err)
	}

	run, err := service.PrepareDataset(experiment.ID)
	if err != nil {
		t.Fatalf("prepare dataset: %v", err)
	}
	if run.Status != store.RunQueued || run.JobID == "" {
		t.Fatalf("unexpected initial run: %#v", run)
	}
	if _, err := service.PrepareDataset(experiment.ID); err == nil {
		t.Fatal("expected duplicate active run to be rejected")
	}

	if err := service.ApplyWorkerEvent("progress", run.JobID, workers.RawEvent{
		"progress": 0.05, "phase": "preparing_dataset", "message": "Preparing records",
	}); err != nil {
		t.Fatal(err)
	}
	if err := service.ApplyWorkerEvent("artifact", run.JobID, workers.RawEvent{
		"kind": "dataset_split_train", "path": "/artifacts/train.jsonl",
		"checksum": "sha256:test", "record_count": float64(2),
	}); err != nil {
		t.Fatal(err)
	}
	if err := service.ApplyWorkerEvent("complete", run.JobID, workers.RawEvent{
		"status": "success", "message": "Prepared 2 records.",
	}); err != nil {
		t.Fatal(err)
	}

	runs, err := service.ListRuns(experiment.ID)
	if err != nil {
		t.Fatal(err)
	}
	if len(runs) != 1 || runs[0].Status != store.RunSucceeded ||
		runs[0].Progress != 1 || len(runs[0].Artifacts) != 1 ||
		runs[0].Artifacts[0].Checksum != "sha256:test" {
		t.Fatalf("unexpected persisted run: %#v", runs)
	}

	interrupted, err := service.PrepareDataset(experiment.ID)
	if err != nil {
		t.Fatalf("queue second dataset preparation: %v", err)
	}
	if err := runStore.FailInterruptedRuns(); err != nil {
		t.Fatalf("recover interrupted run: %v", err)
	}
	runs, err = service.ListRuns(experiment.ID)
	if err != nil {
		t.Fatal(err)
	}
	var recovered store.ExperimentRun
	for _, candidate := range runs {
		if candidate.ID == interrupted.ID {
			recovered = candidate
		}
	}
	if recovered.Status != store.RunFailed || recovered.Error == "" {
		t.Fatalf("interrupted run was not recovered as failed: %#v", recovered)
	}
}


func TestRunBaselineRequiresPreparedTestSplitAndQueuesDurableRun(t *testing.T) {
	db := newDatasetServiceTestDB(t)
	datasetStore := store.NewDataset(db)
	dataset := store.DatasetRecord{
		ID: "dataset-baseline", Name: "Wound images", CaseName: "wound-triage",
		SourceType: store.LocalImageFolder, SourceURI: "/data/wounds",
	}
	version := store.DatasetVersion{
		ID: "version-baseline", DatasetID: dataset.ID, Label: "v1",
		SourceRevision: "local", Fingerprint: "fingerprint-baseline", ValidationState: store.DatasetReady,
		Metadata: store.DatasetMetadata{
			RecordCount: 4,
			Labels: []store.DatasetLabel{
				{Name: "healthy", Count: 2}, {Name: "infected", Count: 2},
			},
			Fingerprint: "fingerprint-baseline",
		},
	}
	if err := datasetStore.CreateDataset(dataset, version); err != nil {
		t.Fatal(err)
	}
	runStore := store.NewRunStore(db)
	service := NewExperimentService(datasetStore, runStore, workers.NewWorker(""), t.TempDir())
	experiment, err := service.CreateExperiment(CreateExperimentRequest{
		Name: "Baseline inference", CaseName: dataset.CaseName, DatasetVersionID: version.ID,
		Config: store.ExperimentConfig{
			SplitPolicy: "stratified", TrainRatio: 0.5, ValidationRatio: 0.25, TestRatio: 0.25,
			Seed: 7, LabelMapping: map[string]string{"healthy": "negative", "infected": "positive"},
		},
	})
	if err != nil {
		t.Fatalf("create experiment: %v", err)
	}
	prepared, err := service.PrepareDataset(experiment.ID)
	if err != nil {
		t.Fatalf("queue preparation: %v", err)
	}
	if err := os.MkdirAll(prepared.OutputDir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(prepared.OutputDir, "test.jsonl"), []byte("{\"image\":\"/tmp/test.png\",\"label\":\"positive\"}\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := runStore.AddArtifact(store.ExperimentArtifact{
		ID: "dataset-manifest", RunID: prepared.ID, Kind: "dataset_manifest",
		Path: filepath.Join(prepared.OutputDir, "dataset_manifest.json"), Checksum: "sha256:manifest",
	}); err != nil {
		t.Fatal(err)
	}
	if err := runStore.CompleteRun(prepared.ID, "Prepared test split."); err != nil {
		t.Fatal(err)
	}

	baseline, err := service.RunBaseline(experiment.ID, prepared.ID, "http://127.0.0.1:8082/v1", "")
	if err != nil {
		t.Fatalf("queue baseline inference: %v", err)
	}
	if baseline.Status != store.RunQueued || baseline.JobID == "" ||
		!strings.HasSuffix(baseline.OutputDir, filepath.Join(baseline.ID, "baseline")) {
		t.Fatalf("unexpected baseline run: %#v", baseline)
	}
	if _, err := service.RunBaseline(experiment.ID, prepared.ID, "file:///tmp", ""); err == nil {
		t.Fatal("expected invalid runtime endpoint to be rejected")
	}
	if _, err := service.RunBaseline(experiment.ID, prepared.ID, "http://user:secret@127.0.0.1:8082/v1", ""); err == nil {
		t.Fatal("expected embedded runtime credentials to be rejected")
	}
	if _, err := service.RunBaseline(experiment.ID, baseline.ID, "http://127.0.0.1:8082/v1", ""); err == nil {
		t.Fatal("expected a baseline run without a dataset manifest to be rejected")
	}
}

func newDatasetServiceTestStore(t *testing.T) *store.DatasetStore {
	return store.NewDataset(newDatasetServiceTestDB(t))
}

func newDatasetServiceTestDB(t *testing.T) *sql.DB {
	t.Helper()
	db, err := sql.Open("sqlite", ":memory:")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close() })
	_, err = db.Exec(`
		CREATE TABLE datasets (
			id TEXT PRIMARY KEY, name TEXT NOT NULL, case_name TEXT NOT NULL,
			source_type TEXT NOT NULL, source_uri TEXT NOT NULL,
			created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
		);
		CREATE TABLE dataset_versions (
			id TEXT PRIMARY KEY, dataset_id TEXT NOT NULL, version_label TEXT NOT NULL,
			source_revision TEXT NOT NULL DEFAULT '', source_config_json TEXT NOT NULL DEFAULT '{}',
			metadata_json TEXT NOT NULL DEFAULT '{}', fingerprint TEXT NOT NULL DEFAULT '',
			validation_status TEXT NOT NULL DEFAULT 'validating',
			validation_error TEXT NOT NULL DEFAULT '', job_id TEXT NOT NULL DEFAULT '',
			created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
			UNIQUE(dataset_id, version_label)
		);
		CREATE TABLE experiments (
			id TEXT PRIMARY KEY, name TEXT NOT NULL, case_name TEXT NOT NULL,
			dataset_version_id TEXT NOT NULL, config_json TEXT NOT NULL,
			created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
		);
		CREATE TABLE experiment_runs (
			id TEXT PRIMARY KEY, experiment_id TEXT NOT NULL, job_id TEXT NOT NULL UNIQUE,
			status TEXT NOT NULL DEFAULT 'queued', progress REAL NOT NULL DEFAULT 0,
			phase TEXT NOT NULL DEFAULT 'queued', message TEXT NOT NULL DEFAULT '',
			output_dir TEXT NOT NULL, error TEXT NOT NULL DEFAULT '',
			created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, started_at TEXT,
			completed_at TEXT
		);
		CREATE UNIQUE INDEX idx_one_active_experiment_run ON experiment_runs(experiment_id) WHERE status IN ('queued', 'running');
		CREATE TABLE experiment_artifacts (
			id TEXT PRIMARY KEY, run_id TEXT NOT NULL, kind TEXT NOT NULL, path TEXT NOT NULL,
			checksum TEXT NOT NULL DEFAULT '', record_count INTEGER NOT NULL DEFAULT 0,
			created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
		);
	`)
	if err != nil {
		t.Fatal(err)
	}
	return db
}
