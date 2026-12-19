package services

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"math"
	"net/url"
	"os"
	"path/filepath"
	"sort"
	"strings"

	"app/internal/events"
	"app/internal/store"
	"app/internal/utils"
	"app/internal/workers"
)

type CreateExperimentRequest struct {
	Name             string                 `json:"name"`
	CaseName         string                 `json:"case_name"`
	DatasetVersionID string                 `json:"dataset_version_id"`
	Config           store.ExperimentConfig `json:"config"`
}

type ExperimentService struct {
	datasetStore *store.DatasetStore
	runStore     *store.RunStore
	worker       *workers.Worker
	artifactDir  string
}

func NewExperimentService(
	datasetStore *store.DatasetStore,
	runStore *store.RunStore,
	worker *workers.Worker,
	artifactDir string,
) *ExperimentService {
	return &ExperimentService{
		datasetStore: datasetStore,
		runStore: runStore,
		worker: worker,
		artifactDir: artifactDir,
	}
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

// PrepareDataset creates a durable run and asks the Python worker to materialize
// the saved dataset configuration. It does not start model inference or training.
func (s *ExperimentService) PrepareDataset(experimentID string) (store.ExperimentRun, error) {
	if s.runStore == nil || s.worker == nil {
		return store.ExperimentRun{}, errors.New("experiment execution is not configured")
	}
	experiment, err := s.datasetStore.GetExperiment(experimentID)
	if err != nil {
		return store.ExperimentRun{}, fmt.Errorf("load experiment configuration: %w", err)
	}
	dataset, version, err := s.datasetStore.GetDatasetVersion(experiment.DatasetVersionID)
	if err != nil {
		return store.ExperimentRun{}, fmt.Errorf("load experiment dataset version: %w", err)
	}
	if version.ValidationState != store.DatasetReady {
		return store.ExperimentRun{}, errors.New("dataset version must pass validation before preparation")
	}
	if dataset.SourceType != store.LocalImageFolder &&
		dataset.SourceType != store.ImageManifest &&
		dataset.SourceType != store.HuggingFace {
		return store.ExperimentRun{}, fmt.Errorf("unsupported dataset source type %q", dataset.SourceType)
	}
	active, err := s.runStore.HasActiveRun(experiment.ID)
	if err != nil {
		return store.ExperimentRun{}, fmt.Errorf("check active experiment runs: %w", err)
	}
	if active {
		return store.ExperimentRun{}, errors.New("this experiment already has a run in progress")
	}

	runID, jobID := utils.NewId("run"), utils.NewId("job")
	outputDir := filepath.Join(s.artifactDir, "experiments", experiment.ID, runID, "dataset")
	expectedFingerprint := version.Fingerprint
	if expectedFingerprint == "" {
		expectedFingerprint = version.Metadata.Fingerprint
	}
	run := store.ExperimentRun{
		ID: runID, ExperimentID: experiment.ID, JobID: jobID,
		Status: store.RunQueued, Phase: "queued",
		Message: "Dataset preparation is queued.", OutputDir: outputDir,
	}
	if err := s.runStore.CreateRun(run); err != nil {
		return store.ExperimentRun{}, err
	}

	job := events.JobPayload{
		JobID: jobID,
		Action: events.ActionPrepareDataset,
		Config: map[string]any{
			"source_type": string(dataset.SourceType),
			"source_uri": dataset.SourceURI,
			"experiment_id": experiment.ID,
			"dataset_version_id": version.ID,
			"source_revision": version.SourceRevision,
			"expected_fingerprint": expectedFingerprint,
			"dataset_config": map[string]any{
				"image_column": version.Config.ImageColumn,
				"label_column": version.Config.LabelColumn,
				"split_column": version.Config.SplitColumn,
				"subset": version.Config.Subset,
				"cache_dir": version.Metadata.CachePath,
			},
			"split_policy": experiment.Config.SplitPolicy,
			"train_ratio": experiment.Config.TrainRatio,
			"validation_ratio": experiment.Config.ValidationRatio,
			"test_ratio": experiment.Config.TestRatio,
			"seed": experiment.Config.Seed,
			"label_mapping": experiment.Config.LabelMapping,
			"resize_width": experiment.Config.ResizeWidth,
			"resize_height": experiment.Config.ResizeHeight,
			"normalize_images": experiment.Config.NormalizeImages,
			"output_dir": outputDir,
		},
	}
	if err := s.worker.Enqueue(context.Background(), job); err != nil {
		failErr := s.runStore.FailRun(run.ID, err.Error())
		return store.ExperimentRun{}, errors.Join(
			fmt.Errorf("enqueue dataset preparation: %w", err), failErr,
		)
	}
	return run, nil
}

// RunBaseline executes zero-shot image classification against a prepared test split
// through a llama.cpp OpenAI-compatible server. It reuses the durable run store.
func (s *ExperimentService) RunBaseline(
	experimentID, preparedRunID, endpoint, model string,
) (store.ExperimentRun, error) {
	if s.runStore == nil || s.worker == nil {
		return store.ExperimentRun{}, errors.New("experiment execution is not configured")
	}
	endpoint = strings.TrimSpace(endpoint)
	parsedEndpoint, err := url.ParseRequestURI(endpoint)
	if err != nil || (parsedEndpoint.Scheme != "http" && parsedEndpoint.Scheme != "https") || parsedEndpoint.Host == "" || parsedEndpoint.User != nil || parsedEndpoint.RawQuery != "" || parsedEndpoint.Fragment != "" || !strings.HasSuffix(strings.TrimRight(parsedEndpoint.Path, "/"), "/v1") {
		return store.ExperimentRun{}, errors.New("runtime endpoint must be an HTTP(S) base URL without query or fragment")
	}
	experiment, err := s.datasetStore.GetExperiment(experimentID)
	if err != nil {
		return store.ExperimentRun{}, fmt.Errorf("load experiment configuration: %w", err)
	}
	_, version, err := s.datasetStore.GetDatasetVersion(experiment.DatasetVersionID)
	if err != nil {
		return store.ExperimentRun{}, fmt.Errorf("load baseline dataset version: %w", err)
	}
	runs, err := s.runStore.ListRuns(experiment.ID)
	if err != nil {
		return store.ExperimentRun{}, fmt.Errorf("load prepared dataset runs: %w", err)
	}
	var preparedRun *store.ExperimentRun
	for i := range runs {
		if runs[i].ID == preparedRunID {
			preparedRun = &runs[i]
			break
		}
	}
	if preparedRun == nil || preparedRun.Status != store.RunSucceeded {
		return store.ExperimentRun{}, errors.New("choose a successfully completed dataset preparation run")
	}
	hasManifest := false
	for _, artifact := range preparedRun.Artifacts {
		if artifact.Kind == "dataset_manifest" {
			hasManifest = true
			break
		}
	}
	if !hasManifest {
		return store.ExperimentRun{}, errors.New("selected run does not contain a prepared dataset manifest")
	}
	testManifest := filepath.Join(preparedRun.OutputDir, "test.jsonl")
	if _, err := os.Stat(testManifest); err != nil {
		return store.ExperimentRun{}, fmt.Errorf("prepared test split is unavailable: %w", err)
	}
	active, err := s.runStore.HasActiveRun(experiment.ID)
	if err != nil {
		return store.ExperimentRun{}, fmt.Errorf("check active experiment runs: %w", err)
	}
	if active {
		return store.ExperimentRun{}, errors.New("this experiment already has a run in progress")
	}

	labels := make([]string, 0, len(experiment.Config.LabelMapping))
	seen := make(map[string]struct{}, len(experiment.Config.LabelMapping))
	for _, label := range experiment.Config.LabelMapping {
		label = strings.TrimSpace(label)
		if label == "" {
			continue
		}
		if _, ok := seen[label]; !ok {
			seen[label] = struct{}{}
			labels = append(labels, label)
		}
	}
	sort.Strings(labels)
	if len(labels) < 2 {
		return store.ExperimentRun{}, errors.New("baseline classification requires at least two target labels")
	}

	runID, jobID := utils.NewId("run"), utils.NewId("job")
	outputDir := filepath.Join(s.artifactDir, "experiments", experiment.ID, runID, "baseline")
	run := store.ExperimentRun{
		ID: runID, ExperimentID: experiment.ID, JobID: jobID,
		Status: store.RunQueued, Phase: "queued",
		Message: "Baseline inference is queued.", OutputDir: outputDir,
	}
	if err := s.runStore.CreateRun(run); err != nil {
		return store.ExperimentRun{}, err
	}
	job := events.JobPayload{
		JobID: jobID, Action: events.ActionRunBaseline,
		Config: map[string]any{
			"experiment_id": experiment.ID,
			"dataset_version_id": experiment.DatasetVersionID,
			"source_revision": version.SourceRevision,
			"prepared_run_id": preparedRun.ID,
			"endpoint": endpoint,
			"model": strings.TrimSpace(model),
			"labels": labels,
			"resize_width": experiment.Config.ResizeWidth,
			"resize_height": experiment.Config.ResizeHeight,
			"normalize_images": experiment.Config.NormalizeImages,
			"test_manifest_path": testManifest,
			"output_dir": outputDir,
		},
	}
	if err := s.worker.Enqueue(context.Background(), job); err != nil {
		failErr := s.runStore.FailRun(run.ID, err.Error())
		return store.ExperimentRun{}, errors.Join(
			fmt.Errorf("enqueue baseline inference: %w", err), failErr,
		)
	}
	return run, nil
}

func (s *ExperimentService) ListRuns(experimentID string) ([]store.ExperimentRun, error) {
	if _, err := s.datasetStore.GetExperiment(experimentID); err != nil {
		return nil, fmt.Errorf("load experiment configuration: %w", err)
	}
	return s.runStore.ListRuns(experimentID)
}

func (s *ExperimentService) ApplyWorkerEvent(eventType, jobID string, payload workers.RawEvent) error {
	if s.runStore == nil {
		return nil
	}
	run, err := s.runStore.GetRunByJobID(jobID)
	if errors.Is(err, sql.ErrNoRows) {
		return nil
	}
	if err != nil {
		return fmt.Errorf("find experiment run for worker job: %w", err)
	}

	switch eventType {
	case "progress":
		progress, _ := payload["progress"].(float64)
		phase, _ := payload["phase"].(string)
		message, _ := payload["message"].(string)
		return s.runStore.UpdateProgress(run.ID, phase, message, progress)
	case "artifact":
		kind, _ := payload["kind"].(string)
		path, _ := payload["path"].(string)
		checksum, _ := payload["checksum"].(string)
		recordCount, _ := payload["record_count"].(float64)
		if kind == "" || path == "" || checksum == "" {
			return errors.New("worker returned an incomplete artifact record")
		}
		return s.runStore.AddArtifact(store.ExperimentArtifact{
			ID: utils.NewId("art"), RunID: run.ID, Kind: kind, Path: path,
			Checksum: checksum, RecordCount: int(recordCount),
		})
	case "complete":
		status, _ := payload["status"].(string)
		message, _ := payload["message"].(string)
		if status != "success" {
			if message == "" {
				message = "The experiment worker action did not complete successfully."
			}
			return s.runStore.FailRun(run.ID, message)
		}
		return s.runStore.CompleteRun(run.ID, message)
	case "error":
		message, _ := payload["message"].(string)
		if message == "" {
			message = "The worker reported an unspecified error."
		}
		return s.runStore.FailRun(run.ID, message)
	}
	return nil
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
