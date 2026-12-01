package services

import (
	"errors"
	"fmt"
	"math"
	"strings"

	"app/internal/store"
	"app/internal/utils"
)

type CreateExperimentRequest struct {
	Name             string                 `json:"name"`
	CaseName         string                 `json:"case_name"`
	DatasetVersionID string                 `json:"dataset_version_id"`
	Config           store.ExperimentConfig `json:"config"`
}

type ExperimentService struct {
	datasetStore *store.DatasetStore
}

func NewExperimentService(datasetStore *store.DatasetStore) *ExperimentService {
	return &ExperimentService{datasetStore: datasetStore}
}

func (s *ExperimentService) CreateExperiment(request CreateExperimentRequest) (store.ExperimentRecord, error) {
	request.Name = strings.TrimSpace(request.Name)
	request.CaseName = strings.TrimSpace(request.CaseName)
	if request.Name == "" || request.CaseName == "" || request.DatasetVersionID == "" {
		return store.ExperimentRecord{}, errors.New("experiment name, case, and dataset version are required")
	}

	dataset, version, err := s.datasetStore.GetDatasetVersion(request.DatasetVersionID)
	if err != nil {
		return store.ExperimentRecord{}, fmt.Errorf("load selected dataset version: %w", err)
	}
	if version.ValidationState != store.DatasetReady {
		return store.ExperimentRecord{}, errors.New("selected dataset version has not passed validation")
	}
	if request.CaseName != dataset.CaseName {
		return store.ExperimentRecord{}, errors.New("selected dataset does not belong to the chosen case")
	}
	if err := validateExperimentConfig(&request.Config, version.Metadata); err != nil {
		return store.ExperimentRecord{}, err
	}

	experiment := store.ExperimentRecord{
		ID: utils.NewId("exp"), Name: request.Name, CaseName: request.CaseName,
		DatasetVersionID: version.ID, DatasetName: dataset.Name,
		VersionLabel: version.Label, Config: request.Config,
	}
	if err := s.datasetStore.CreateExperiment(experiment); err != nil {
		return store.ExperimentRecord{}, err
	}
	return experiment, nil
}

func (s *ExperimentService) ListExperiments() ([]store.ExperimentRecord, error) {
	return s.datasetStore.ListExperiments()
}

func validateExperimentConfig(config *store.ExperimentConfig, metadata store.DatasetMetadata) error {
	switch config.SplitPolicy {
	case "", "native":
		if config.SplitPolicy == "" {
			config.SplitPolicy = "native"
		}
		if len(metadata.Splits) == 0 {
			return errors.New("dataset has no native splits; choose deterministic stratified splits")
		}
	case "stratified":
		sum := config.TrainRatio + config.ValidationRatio + config.TestRatio
		if config.TrainRatio < 0 || config.ValidationRatio < 0 || config.TestRatio < 0 ||
			math.Abs(sum-1) > 0.0001 {
			return errors.New("train, validation, and test ratios must be non-negative and sum to 1")
		}
	default:
		return fmt.Errorf("unsupported split policy %q", config.SplitPolicy)
	}

	if config.SplitPolicy == "stratified" && config.Seed < 0 {
		return errors.New("split seed cannot be negative")
	}
	if config.ResizeWidth == 0 {
		config.ResizeWidth = 224
	}
	if config.ResizeHeight == 0 {
		config.ResizeHeight = 224
	}
	if config.ResizeWidth < 16 || config.ResizeHeight < 16 ||
		config.ResizeWidth > 4096 || config.ResizeHeight > 4096 {
		return errors.New("preprocessing dimensions must be between 16 and 4096 pixels")
	}
	for _, label := range metadata.Labels {
		if strings.TrimSpace(config.LabelMapping[label.Name]) == "" {
			return fmt.Errorf("map dataset label %q to a case label", label.Name)
		}
	}
	return nil
}
