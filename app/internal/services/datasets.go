package services

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"path/filepath"
	"strings"
	"sync"

	"app/internal/events"
	"app/internal/store"
	"app/internal/utils"
	"app/internal/workers"
)

type DatasetRegistration struct {
	Name       string                    `json:"name"`
	CaseName   string                    `json:"case_name"`
	SourceType store.DatasetSourceType   `json:"source_type"`
	SourceURI  string                    `json:"source_uri"`
	Revision   string                    `json:"revision"`
	Config     store.DatasetSourceConfig `json:"config"`
}

type DatasetService struct {
	datasetStore *store.DatasetStore
	worker       *workers.Worker
	cacheDir     string
	jobToVersion map[string]string
	mu           sync.Mutex
}

func NewDatasetService(datasetStore *store.DatasetStore, worker *workers.Worker, artifactDir string) *DatasetService {
	return &DatasetService{
		datasetStore: datasetStore,
		worker:       worker,
		cacheDir:     filepath.Join(artifactDir, "datasets"),
		jobToVersion: make(map[string]string),
	}
}

func (s *DatasetService) RegisterDataset(request DatasetRegistration) (store.DatasetRecord, error) {
	request.Name = strings.TrimSpace(request.Name)
	request.CaseName = strings.TrimSpace(request.CaseName)
	request.SourceURI = strings.TrimSpace(request.SourceURI)
	request.Revision = strings.TrimSpace(request.Revision)
	if request.Name == "" || request.CaseName == "" || request.SourceURI == "" {
		return store.DatasetRecord{}, errors.New("dataset name, case, and source are required")
	}
	switch request.SourceType {
	case store.LocalImageFolder, store.ImageManifest:
		request.Revision = "local"
	case store.HuggingFace:
		if request.Revision == "" {
			request.Revision = "main"
		}
	default:
		return store.DatasetRecord{}, fmt.Errorf("unsupported dataset source type %q", request.SourceType)
	}
	request.Config.Revision = request.Revision

	datasetID := utils.NewId("ds")
	versionID := utils.NewId("dsv")
	dataset := store.DatasetRecord{
		ID: datasetID, Name: request.Name, CaseName: request.CaseName,
		SourceType: request.SourceType, SourceURI: request.SourceURI,
	}
	version := store.DatasetVersion{
		ID: versionID, DatasetID: datasetID, Label: "v1",
		SourceRevision: request.Revision, Config: request.Config,
		ValidationState: store.DatasetValidating, JobID: utils.NewId("inspect"),
	}
	if err := s.datasetStore.CreateDataset(dataset, version); err != nil {
		return store.DatasetRecord{}, fmt.Errorf("create dataset record: %w", err)
	}
	if err := s.enqueueValidation(dataset, &version); err != nil {
		statusErr := s.datasetStore.FailDatasetVersion(version.ID, err.Error())
		return store.DatasetRecord{}, errors.Join(err, statusErr)
	}
	dataset.Versions = []store.DatasetVersion{version}
	return dataset, nil
}

func (s *DatasetService) RefreshDataset(datasetID string) (store.DatasetVersion, error) {
	datasets, err := s.datasetStore.ListDatasets()
	if err != nil {
		return store.DatasetVersion{}, err
	}
	for _, dataset := range datasets {
		if dataset.ID != datasetID {
			continue
		}
		if len(dataset.Versions) == 0 {
			return store.DatasetVersion{}, errors.New("dataset has no version to refresh")
		}
		latest := dataset.Versions[0]
		for _, version := range dataset.Versions {
			if version.ValidationState == store.DatasetValidating {
				return store.DatasetVersion{}, errors.New("dataset validation is already in progress")
			}
		}
		revision := latest.Config.Revision
		if revision == "" {
			revision = latest.SourceRevision
		}
		version := store.DatasetVersion{
			ID: utils.NewId("dsv"), DatasetID: dataset.ID,
			Label:          fmt.Sprintf("v%d", len(dataset.Versions)+1),
			SourceRevision: revision, Config: latest.Config,
			ValidationState: store.DatasetValidating, JobID: utils.NewId("inspect"),
		}
		if err := s.datasetStore.CreateDatasetVersion(dataset.ID, version); err != nil {
			return store.DatasetVersion{}, err
		}
		if err := s.enqueueValidation(dataset, &version); err != nil {
			statusErr := s.datasetStore.FailDatasetVersion(version.ID, err.Error())
			return version, errors.Join(err, statusErr)
		}
		return version, nil
	}
	return store.DatasetVersion{}, fmt.Errorf("dataset %q not found", datasetID)
}

func (s *DatasetService) enqueueValidation(dataset store.DatasetRecord, version *store.DatasetVersion) error {
	job := events.JobPayload{
		JobID:  version.JobID,
		Action: events.ActionInspectDataset,
		Config: map[string]any{
			"source_type": string(dataset.SourceType),
			"source_uri":  dataset.SourceURI,
			"revision":    version.SourceRevision,
			"config":      version.Config,
			"cache_dir":   filepath.Join(s.cacheDir, dataset.ID, version.ID),
		},
	}
	s.mu.Lock()
	s.jobToVersion[version.JobID] = version.ID
	s.mu.Unlock()
	if err := s.worker.Enqueue(context.Background(), job); err != nil {
		s.mu.Lock()
		delete(s.jobToVersion, version.JobID)
		s.mu.Unlock()
		return fmt.Errorf("enqueue dataset validation: %w", err)
	}
	return nil
}

func (s *DatasetService) ListDatasets() ([]store.DatasetRecord, error) {
	return s.datasetStore.ListDatasets()
}

func (s *DatasetService) ApplyWorkerEvent(eventType, jobID string, payload workers.RawEvent) error {
	s.mu.Lock()
	versionID, tracked := s.jobToVersion[jobID]
	s.mu.Unlock()
	if !tracked {
		return nil
	}

	switch eventType {
	case "complete":
		status, _ := payload["status"].(string)
		if status != "success" {
			message, _ := payload["message"].(string)
			if message == "" {
				message = "Dataset validation did not complete successfully."
			}
			return s.finishFailedValidation(jobID, versionID, message)
		}

		metadataBytes, err := json.Marshal(payload["metadata"])
		if err != nil {
			return s.finishFailedValidation(jobID, versionID, "Dataset validation returned invalid metadata.")
		}
		var metadata store.DatasetMetadata
		if err := json.Unmarshal(metadataBytes, &metadata); err != nil {
			return s.finishFailedValidation(jobID, versionID, "Dataset validation returned invalid metadata.")
		}
		if metadata.RecordCount <= 0 || len(metadata.Labels) == 0 ||
			metadata.ImageColumn == "" || metadata.LabelColumn == "" ||
			metadata.Fingerprint == "" {
			return s.finishFailedValidation(jobID, versionID, "Dataset validation returned incomplete metadata.")
		}
		revision, _ := payload["source_revision"].(string)
		if strings.TrimSpace(revision) == "" {
			return s.finishFailedValidation(jobID, versionID, "Dataset validation returned no source revision.")
		}
		if err := s.datasetStore.CompleteDatasetVersion(versionID, revision, metadata); err != nil {
			return err
		}
		s.clearJob(jobID)
	case "error":
		message, _ := payload["message"].(string)
		if message == "" {
			message = "Dataset validation failed."
		}
		return s.finishFailedValidation(jobID, versionID, message)
	}
	return nil
}

func (s *DatasetService) finishFailedValidation(jobID, versionID, message string) error {
	if err := s.datasetStore.FailDatasetVersion(versionID, message); err != nil {
		return err
	}
	s.clearJob(jobID)
	return nil
}

func (s *DatasetService) clearJob(jobID string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	delete(s.jobToVersion, jobID)
}
