package store

import (
	"database/sql"
	"encoding/json"
	"fmt"
)

type DatasetSourceType string

const (
	LocalImageFolder DatasetSourceType = "local_folder"
	ImageManifest    DatasetSourceType = "manifest"
	HuggingFace      DatasetSourceType = "huggingface"
)

const (
	DatasetValidating = "validating"
	DatasetReady      = "ready"
	DatasetFailed     = "failed"
)

type DatasetSourceConfig struct {
	ImageColumn string `json:"image_column"`
	LabelColumn string `json:"label_column"`
	SplitColumn string `json:"split_column"`
	Subset      string `json:"subset"`
	Revision    string `json:"revision"`
}

type DatasetLabel struct {
	Name  string `json:"name"`
	Count int    `json:"count"`
}

type DatasetSplit struct {
	Name  string `json:"name"`
	Count int    `json:"count"`
}

type DatasetMetadata struct {
	RecordCount int            `json:"record_count"`
	Labels      []DatasetLabel `json:"labels"`
	Splits      []DatasetSplit `json:"splits"`
	ImageColumn string         `json:"image_column"`
	LabelColumn string         `json:"label_column"`
	SplitColumn string         `json:"split_column"`
	CachePath   string         `json:"cache_path"`
	Fingerprint string         `json:"fingerprint"`
}

type DatasetVersion struct {
	ID              string              `json:"id"`
	DatasetID       string              `json:"dataset_id"`
	Label           string              `json:"label"`
	SourceRevision  string              `json:"source_revision"`
	Config          DatasetSourceConfig `json:"config"`
	Metadata        DatasetMetadata     `json:"metadata"`
	Fingerprint     string              `json:"fingerprint"`
	ValidationState string              `json:"validation_state"`
	ValidationError string              `json:"validation_error"`
	JobID           string              `json:"job_id,omitempty"`
	CreatedAt       string              `json:"created_at"`
}

type DatasetRecord struct {
	ID         string            `json:"id"`
	Name       string            `json:"name"`
	CaseName   string            `json:"case_name"`
	SourceType DatasetSourceType `json:"source_type"`
	SourceURI  string            `json:"source_uri"`
	CreatedAt  string            `json:"created_at"`
	Versions   []DatasetVersion  `json:"versions"`
}

type ExperimentConfig struct {
	SplitPolicy     string            `json:"split_policy"`
	TrainRatio      float64           `json:"train_ratio"`
	ValidationRatio float64           `json:"validation_ratio"`
	TestRatio       float64           `json:"test_ratio"`
	Seed            int               `json:"seed"`
	LabelMapping    map[string]string `json:"label_mapping"`
	ResizeWidth     int               `json:"resize_width"`
	ResizeHeight    int               `json:"resize_height"`
	NormalizeImages bool              `json:"normalize_images"`
}

type ExperimentRecord struct {
	ID               string           `json:"id"`
	Name             string           `json:"name"`
	CaseName         string           `json:"case_name"`
	DatasetVersionID string           `json:"dataset_version_id"`
	DatasetName      string           `json:"dataset_name"`
	VersionLabel     string           `json:"version_label"`
	Config           ExperimentConfig `json:"config"`
	CreatedAt        string           `json:"created_at"`
}

type DatasetStore struct {
	db *sql.DB
}

func NewDataset(db *sql.DB) *DatasetStore {
	return &DatasetStore{db: db}
}

func (s *DatasetStore) CreateDataset(dataset DatasetRecord, version DatasetVersion) error {
	configJSON, err := json.Marshal(version.Config)
	if err != nil {
		return fmt.Errorf("encode dataset source config: %w", err)
	}
	metadataJSON, err := json.Marshal(version.Metadata)
	if err != nil {
		return fmt.Errorf("encode dataset metadata: %w", err)
	}

	tx, err := s.db.Begin()
	if err != nil {
		return fmt.Errorf("begin dataset registration: %w", err)
	}
	defer tx.Rollback()

	_, err = tx.Exec(
		`INSERT INTO datasets (id, name, case_name, source_type, source_uri)
		VALUES (?, ?, ?, ?, ?)`,
		dataset.ID, dataset.Name, dataset.CaseName, dataset.SourceType, dataset.SourceURI,
	)
	if err != nil {
		return fmt.Errorf("insert dataset: %w", err)
	}
	_, err = tx.Exec(
		`INSERT INTO dataset_versions
		(id, dataset_id, version_label, source_revision, source_config_json, metadata_json,
		 fingerprint, validation_status, validation_error, job_id)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		version.ID, dataset.ID, version.Label, version.SourceRevision, string(configJSON),
		string(metadataJSON), version.Fingerprint, version.ValidationState,
		version.ValidationError, version.JobID,
	)
	if err != nil {
		return fmt.Errorf("insert dataset version: %w", err)
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("commit dataset registration: %w", err)
	}
	return nil
}

func (s *DatasetStore) CreateDatasetVersion(datasetID string, version DatasetVersion) error {
	configJSON, err := json.Marshal(version.Config)
	if err != nil {
		return fmt.Errorf("encode dataset source config: %w", err)
	}
	metadataJSON, err := json.Marshal(version.Metadata)
	if err != nil {
		return fmt.Errorf("encode dataset metadata: %w", err)
	}
	_, err = s.db.Exec(
		`INSERT INTO dataset_versions
		(id, dataset_id, version_label, source_revision, source_config_json, metadata_json,
		 fingerprint, validation_status, validation_error, job_id)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		version.ID, datasetID, version.Label, version.SourceRevision, string(configJSON),
		string(metadataJSON), version.Fingerprint, version.ValidationState,
		version.ValidationError, version.JobID,
	)
	if err != nil {
		return fmt.Errorf("insert dataset version: %w", err)
	}
	return nil
}

func (s *DatasetStore) ListDatasets() ([]DatasetRecord, error) {
	rows, err := s.db.Query(
		`SELECT id, name, case_name, source_type, source_uri, created_at
		FROM datasets ORDER BY created_at DESC, name COLLATE NOCASE`,
	)
	if err != nil {
		return nil, fmt.Errorf("query datasets: %w", err)
	}
	defer rows.Close()

	var datasets []DatasetRecord
	for rows.Next() {
		var dataset DatasetRecord
		if err := rows.Scan(
			&dataset.ID, &dataset.Name, &dataset.CaseName, &dataset.SourceType,
			&dataset.SourceURI, &dataset.CreatedAt,
		); err != nil {
			return nil, fmt.Errorf("scan dataset: %w", err)
		}
		datasets = append(datasets, dataset)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("iterate datasets: %w", err)
	}
	if err := rows.Close(); err != nil {
		return nil, fmt.Errorf("close dataset rows: %w", err)
	}

	for i := range datasets {
		datasets[i].Versions, err = s.listVersions(datasets[i].ID)
		if err != nil {
			return nil, err
		}
	}
	return datasets, nil
}

func (s *DatasetStore) GetDatasetVersion(versionID string) (DatasetRecord, DatasetVersion, error) {
	var dataset DatasetRecord
	var version DatasetVersion
	var configJSON, metadataJSON string
	err := s.db.QueryRow(
		`SELECT d.id, d.name, d.case_name, d.source_type, d.source_uri, d.created_at,
			v.id, v.dataset_id, v.version_label, v.source_revision, v.source_config_json,
			v.metadata_json, v.fingerprint, v.validation_status, v.validation_error, v.job_id, v.created_at
		FROM dataset_versions v JOIN datasets d ON d.id = v.dataset_id
		WHERE v.id = ?`,
		versionID,
	).Scan(
		&dataset.ID, &dataset.Name, &dataset.CaseName, &dataset.SourceType,
		&dataset.SourceURI, &dataset.CreatedAt, &version.ID, &version.DatasetID,
		&version.Label, &version.SourceRevision, &configJSON, &metadataJSON,
		&version.Fingerprint, &version.ValidationState, &version.ValidationError,
		&version.JobID, &version.CreatedAt,
	)
	if err != nil {
		return DatasetRecord{}, DatasetVersion{}, err
	}
	if err := json.Unmarshal([]byte(configJSON), &version.Config); err != nil {
		return DatasetRecord{}, DatasetVersion{}, fmt.Errorf("decode dataset source config: %w", err)
	}
	if err := json.Unmarshal([]byte(metadataJSON), &version.Metadata); err != nil {
		return DatasetRecord{}, DatasetVersion{}, fmt.Errorf("decode dataset metadata: %w", err)
	}
	return dataset, version, nil
}

func (s *DatasetStore) CompleteDatasetVersion(
	versionID string,
	revision string,
	metadata DatasetMetadata,
) error {
	metadataJSON, err := json.Marshal(metadata)
	if err != nil {
		return fmt.Errorf("encode inspected dataset metadata: %w", err)
	}
	result, err := s.db.Exec(
		`UPDATE dataset_versions SET source_revision = ?, metadata_json = ?, fingerprint = ?,
		 validation_status = ?, validation_error = '', job_id = ''
		WHERE id = ?`,
		revision, string(metadataJSON), metadata.Fingerprint, DatasetReady, versionID,
	)
	if err != nil {
		return fmt.Errorf("save inspected dataset: %w", err)
	}
	return requireUpdatedRow(result)
}

func (s *DatasetStore) FailDatasetVersion(versionID, message string) error {
	result, err := s.db.Exec(
		`UPDATE dataset_versions SET validation_status = ?, validation_error = ?, job_id = ''
		WHERE id = ?`,
		DatasetFailed, message, versionID,
	)
	if err != nil {
		return fmt.Errorf("save dataset validation failure: %w", err)
	}
	return requireUpdatedRow(result)
}

func (s *DatasetStore) FailInterruptedValidations() error {
	_, err := s.db.Exec(
		`UPDATE dataset_versions SET validation_status = ?, validation_error = ?,
		 job_id = '' WHERE validation_status = ?`,
		DatasetFailed, "Dataset validation was interrupted when the application closed.", DatasetValidating,
	)
	if err != nil {
		return fmt.Errorf("recover interrupted dataset validations: %w", err)
	}
	return nil
}

func (s *DatasetStore) CreateExperiment(experiment ExperimentRecord) error {
	configJSON, err := json.Marshal(experiment.Config)
	if err != nil {
		return fmt.Errorf("encode experiment dataset config: %w", err)
	}
	_, err = s.db.Exec(
		`INSERT INTO experiments (id, name, case_name, dataset_version_id, config_json)
		VALUES (?, ?, ?, ?, ?)`,
		experiment.ID, experiment.Name, experiment.CaseName, experiment.DatasetVersionID,
		string(configJSON),
	)
	if err != nil {
		return fmt.Errorf("insert experiment: %w", err)
	}
	return nil
}

func (s *DatasetStore) GetExperiment(experimentID string) (ExperimentRecord, error) {
	experiments, err := s.ListExperiments()
	if err != nil {
		return ExperimentRecord{}, err
	}
	for _, experiment := range experiments {
		if experiment.ID == experimentID {
			return experiment, nil
		}
	}
	return ExperimentRecord{}, sql.ErrNoRows
}

func (s *DatasetStore) ListExperiments() ([]ExperimentRecord, error) {
	rows, err := s.db.Query(
		`SELECT e.id, e.name, e.case_name, e.dataset_version_id, d.name,
			v.version_label, e.config_json, e.created_at
		FROM experiments e
		JOIN dataset_versions v ON v.id = e.dataset_version_id
		JOIN datasets d ON d.id = v.dataset_id
		ORDER BY e.created_at DESC, e.name COLLATE NOCASE`,
	)
	if err != nil {
		return nil, fmt.Errorf("query experiments: %w", err)
	}
	defer rows.Close()

	var experiments []ExperimentRecord
	for rows.Next() {
		var experiment ExperimentRecord
		var configJSON string
		if err := rows.Scan(
			&experiment.ID, &experiment.Name, &experiment.CaseName,
			&experiment.DatasetVersionID, &experiment.DatasetName,
			&experiment.VersionLabel, &configJSON, &experiment.CreatedAt,
		); err != nil {
			return nil, fmt.Errorf("scan experiment: %w", err)
		}
		if err := json.Unmarshal([]byte(configJSON), &experiment.Config); err != nil {
			return nil, fmt.Errorf("decode experiment dataset config: %w", err)
		}
		experiments = append(experiments, experiment)
	}
	return experiments, rows.Err()
}

func (s *DatasetStore) listVersions(datasetID string) ([]DatasetVersion, error) {
	rows, err := s.db.Query(
		`SELECT id, dataset_id, version_label, source_revision, source_config_json,
			metadata_json, fingerprint, validation_status, validation_error, job_id, created_at
		FROM dataset_versions WHERE dataset_id = ? ORDER BY created_at DESC, version_label DESC`,
		datasetID,
	)
	if err != nil {
		return nil, fmt.Errorf("query dataset versions: %w", err)
	}
	defer rows.Close()

	var versions []DatasetVersion
	for rows.Next() {
		var version DatasetVersion
		var configJSON, metadataJSON string
		if err := rows.Scan(
			&version.ID, &version.DatasetID, &version.Label, &version.SourceRevision,
			&configJSON, &metadataJSON, &version.Fingerprint, &version.ValidationState,
			&version.ValidationError, &version.JobID, &version.CreatedAt,
		); err != nil {
			return nil, fmt.Errorf("scan dataset version: %w", err)
		}
		if err := json.Unmarshal([]byte(configJSON), &version.Config); err != nil {
			return nil, fmt.Errorf("decode dataset source config: %w", err)
		}
		if err := json.Unmarshal([]byte(metadataJSON), &version.Metadata); err != nil {
			return nil, fmt.Errorf("decode dataset metadata: %w", err)
		}
		versions = append(versions, version)
	}
	return versions, rows.Err()
}

func requireUpdatedRow(result sql.Result) error {
	count, err := result.RowsAffected()
	if err != nil {
		return fmt.Errorf("check updated row: %w", err)
	}
	if count == 0 {
		return sql.ErrNoRows
	}
	return nil
}
