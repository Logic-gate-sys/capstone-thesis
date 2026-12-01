package store

import (
	"database/sql"
	"testing"

	_ "modernc.org/sqlite"
)

func TestDatasetRegistrationAndExperimentConfiguration(t *testing.T) {
	db := newDatasetStoreTestDB(t)
	datasetStore := NewDataset(db)
	dataset := DatasetRecord{
		ID: "dataset-1", Name: "Wound images", CaseName: "wound-triage",
		SourceType: LocalImageFolder, SourceURI: "/data/wounds",
	}
	version := DatasetVersion{
		ID: "version-1", Label: "v1", SourceRevision: "local",
		Config:          DatasetSourceConfig{ImageColumn: "image", LabelColumn: "label"},
		ValidationState: DatasetValidating, JobID: "inspect-1",
	}
	if err := datasetStore.CreateDataset(dataset, version); err != nil {
		t.Fatalf("create dataset: %v", err)
	}

	metadata := DatasetMetadata{
		RecordCount: 2,
		Labels:      []DatasetLabel{{Name: "infection", Count: 2}},
		Splits:      []DatasetSplit{{Name: "train", Count: 2}},
		Fingerprint: "fingerprint-1",
	}
	if err := datasetStore.CompleteDatasetVersion(version.ID, "sha-1", metadata); err != nil {
		t.Fatalf("complete dataset validation: %v", err)
	}

	datasets, err := datasetStore.ListDatasets()
	if err != nil {
		t.Fatalf("list datasets: %v", err)
	}
	if len(datasets) != 1 || len(datasets[0].Versions) != 1 {
		t.Fatalf("datasets = %#v, want one dataset with one version", datasets)
	}
	gotVersion := datasets[0].Versions[0]
	if gotVersion.ValidationState != DatasetReady ||
		gotVersion.SourceRevision != "sha-1" ||
		gotVersion.Metadata.RecordCount != 2 ||
		gotVersion.Config.ImageColumn != "image" {
		t.Fatalf("unexpected dataset version: %#v", gotVersion)
	}

	experiment := ExperimentRecord{
		ID: "experiment-1", Name: "Wound baseline", CaseName: dataset.CaseName,
		DatasetVersionID: version.ID,
		Config: ExperimentConfig{
			SplitPolicy: "native",
			Seed:        17,
			LabelMapping: map[string]string{
				"infection": "infected",
			},
			ResizeWidth:  224,
			ResizeHeight: 224,
		},
	}
	if err := datasetStore.CreateExperiment(experiment); err != nil {
		t.Fatalf("create experiment: %v", err)
	}
	experiments, err := datasetStore.ListExperiments()
	if err != nil {
		t.Fatalf("list experiments: %v", err)
	}
	if len(experiments) != 1 ||
		experiments[0].DatasetName != dataset.Name ||
		experiments[0].Config.LabelMapping["infection"] != "infected" {
		t.Fatalf("unexpected persisted experiment: %#v", experiments)
	}
}

func TestFailInterruptedDatasetValidations(t *testing.T) {
	db := newDatasetStoreTestDB(t)
	datasetStore := NewDataset(db)
	if _, err := db.Exec(
		`INSERT INTO datasets (id, name, case_name, source_type, source_uri)
		VALUES ('dataset-1', 'Dataset', 'case', 'local_folder', '/data')`,
	); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(
		`INSERT INTO dataset_versions (id, dataset_id, version_label, validation_status, job_id)
		VALUES ('version-1', 'dataset-1', 'v1', ?, 'inspect-1')`,
		DatasetValidating,
	); err != nil {
		t.Fatal(err)
	}

	if err := datasetStore.FailInterruptedValidations(); err != nil {
		t.Fatalf("fail interrupted validations: %v", err)
	}
	_, version, err := datasetStore.GetDatasetVersion("version-1")
	if err != nil {
		t.Fatal(err)
	}
	if version.ValidationState != DatasetFailed || version.JobID != "" || version.ValidationError == "" {
		t.Fatalf("unexpected recovered version state: %#v", version)
	}
}

func newDatasetStoreTestDB(t *testing.T) *sql.DB {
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
	`)
	if err != nil {
		t.Fatal(err)
	}
	return db
}
