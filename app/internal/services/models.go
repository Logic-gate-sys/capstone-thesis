package services

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"

	"app/internal/events"
	"app/internal/store"
	"app/internal/utils"
	"app/internal/workers"
)

type ModelService struct {
	modelStore *store.ModelStore
	worker     *workers.Worker
	modelsDir  string
	jobToModel map[string]string
	modelToJob map[string]string
	mu         sync.Mutex
}

func NewModelService(mdStore *store.ModelStore, wk *workers.Worker, artifactDir string) *ModelService {
	return &ModelService{
		modelStore: mdStore,
		worker:     wk,
		modelsDir:  filepath.Join(artifactDir, "models"),
		jobToModel: make(map[string]string),
		modelToJob: make(map[string]string),
	}
}

func (ms *ModelService) SearchModels(query string, pipelineTag string, library string, limit int) (string, error) {
	if limit <= 0 {
		limit = 20
	}

	job := events.JobPayload{
		JobID:  utils.NewId("search"),
		Action: events.ActionSearch,
		Config: map[string]any{
			"query":        query,
			"pipeline_tag": pipelineTag,
			"library":      library,
			"limit":        limit,
		},
	}

	if err := ms.worker.Enqueue(context.Background(), job); err != nil {
		return "", fmt.Errorf("send search_model job: %w", err)
	}

	return job.JobID, nil
}

// StartModelDownload initializes a model record in SQLite and enqueues a download job.
func (ms *ModelService) StartModelDownload(repoID string, revision string, family string) (map[string]any, error) {
	if strings.TrimSpace(repoID) == "" {
		return nil, errors.New("repo_id is required")
	}
	repoID = strings.TrimSpace(repoID)
	if revision == "" {
		revision = "main"
	}
	if family == "" {
		family = "qwen-vl"
	}

	modelRec := store.ModelRecord{
		ID:       utils.NewId("mdl"),
		RepoID:   repoID,
		Revision: revision,
		Family:   family,
		Format:   "hf-checkpoint",
		Status:   store.Downloading,
	}

	if err := ms.modelStore.InsertDownloadingModel(modelRec); err != nil {
		return nil, fmt.Errorf("insert downloading model: %w", err)
	}

	jobID := utils.NewId("dl")
	modelRec.JobID = jobID
	job := events.JobPayload{
		JobID:  jobID,
		Action: events.ActionDownload,
		Config: map[string]any{
			"model_id": modelRec.ID,
			"repo_id":  repoID,
			"revision": revision,
			"save_dir": ms.modelsDir,
		},
	}

	ms.mu.Lock()
	ms.jobToModel[jobID] = modelRec.ID
	ms.modelToJob[modelRec.ID] = jobID
	ms.mu.Unlock()

	if err := ms.worker.Enqueue(context.Background(), job); err != nil {
		statusErr := ms.modelStore.SetModelStatus(modelRec.ID, store.Failed)
		ms.clearJob(jobID)
		return nil, errors.Join(fmt.Errorf("send model_download job: %w", err), statusErr)
	}

	return map[string]any{"job_id": jobID, "model": modelRec}, nil
}

func (ms *ModelService) CancelModelDownload(modelID string) error {
	ms.mu.Lock()
	defer ms.mu.Unlock()

	jobID, ok := ms.modelToJob[modelID]
	if !ok {
		return errors.New("model has no active download")
	}
	model, err := ms.modelStore.GetModelRecord(modelID)
	if err != nil {
		return fmt.Errorf("load model before cancellation: %w", err)
	}
	if model.Status == store.Cancelling {
		return nil
	}
	if model.Status != store.Downloading {
		return fmt.Errorf("cannot cancel model in %q state", model.Status)
	}
	if err := ms.modelStore.SetModelStatus(modelID, store.Cancelling); err != nil {
		return fmt.Errorf("mark model as cancelling: %w", err)
	}

	cancelJob := events.JobPayload{
		JobID:  jobID,
		Action: events.ActionCancel,
		Config: map[string]any{"target_job_id": jobID},
	}
	if err := ms.worker.Enqueue(context.Background(), cancelJob); err != nil {
		statusErr := ms.modelStore.SetModelStatus(modelID, store.Downloading)
		return errors.Join(fmt.Errorf("enqueue model cancellation: %w", err), statusErr)
	}
	return nil
}

func (ms *ModelService) DeleteModel(modelID string) error {
	ms.mu.Lock()
	defer ms.mu.Unlock()

	model, err := ms.modelStore.GetModelRecord(modelID)
	if err != nil {
		return fmt.Errorf("load model before deletion: %w", err)
	}
	if _, active := ms.modelToJob[modelID]; active ||
		model.Status == store.Downloading || model.Status == store.Cancelling {
		return errors.New("cancel the active download before deleting this model")
	}

	modelPath, err := ms.modelPath(model)
	if err != nil {
		return err
	}
	if err := os.RemoveAll(modelPath); err != nil {
		return fmt.Errorf("remove model files: %w", err)
	}
	if err := ms.modelStore.DeleteModelRecord(modelID); err != nil {
		return fmt.Errorf("delete model record: %w", err)
	}
	return nil
}

func (ms *ModelService) modelPath(model store.ModelRecord) (string, error) {
	path := model.LocalPath
	if path == "" {
		path = filepath.Join(ms.modelsDir, model.ID)
	}
	root, err := filepath.Abs(ms.modelsDir)
	if err != nil {
		return "", fmt.Errorf("resolve models directory: %w", err)
	}
	target, err := filepath.Abs(path)
	if err != nil {
		return "", fmt.Errorf("resolve model path: %w", err)
	}
	relative, err := filepath.Rel(root, target)
	if err != nil {
		return "", fmt.Errorf("validate model path: %w", err)
	}
	if relative == "." || relative == ".." ||
		strings.Contains(relative, string(filepath.Separator)) ||
		strings.HasPrefix(relative, ".."+string(filepath.Separator)) {
		return "", fmt.Errorf("model path %q is outside the managed models directory", path)
	}
	return target, nil
}

// ListModels returns persisted models from SQLite.
func (ms *ModelService) ListModels() ([]store.ModelRecord, error) {
	models, err := ms.modelStore.ListDownloadedModels()
	if err != nil {
		return nil, err
	}
	ms.mu.Lock()
	defer ms.mu.Unlock()
	for i := range models {
		models[i].JobID = ms.modelToJob[models[i].ID]
	}
	return models, nil
}

func (ms *ModelService) ApplyWorkerEvent(eventType string, jobID string, payload workers.RawEvent) error {
	ms.mu.Lock()
	defer ms.mu.Unlock()

	modelID, tracked := ms.jobToModel[jobID]
	if !tracked {
		return nil
	}

	switch eventType {
	case "artifact":
		localPath, _ := payload["path"].(string)
		checksum, _ := payload["checksum"].(string)
		if localPath != "" {
			if err := ms.modelStore.SetModelArtifact(modelID, localPath, checksum); err != nil {
				return fmt.Errorf("save downloaded model artifact: %w", err)
			}
		}
	case "complete":
		status, _ := payload["status"].(string)
		finalStatus := store.Ready
		if status == "cancelled" {
			finalStatus = store.Cancelled
		} else if status != "success" {
			finalStatus = store.Failed
		}
		if err := ms.modelStore.SetModelStatus(modelID, finalStatus); err != nil {
			ms.clearJobLocked(jobID)
			return fmt.Errorf("save model terminal status: %w", err)
		}
		ms.clearJobLocked(jobID)
	case "error":
		if err := ms.modelStore.SetModelStatus(modelID, store.Failed); err != nil {
			ms.clearJobLocked(jobID)
			return fmt.Errorf("save failed model status: %w", err)
		}
		ms.clearJobLocked(jobID)
	case "cancel_rejected":
		if err := ms.modelStore.SetModelStatus(modelID, store.Downloading); err != nil {
			return fmt.Errorf("restore model download state: %w", err)
		}
	}
	return nil
}

func (ms *ModelService) clearJob(jobID string) {
	ms.mu.Lock()
	defer ms.mu.Unlock()
	ms.clearJobLocked(jobID)
}

func (ms *ModelService) clearJobLocked(jobID string) {
	if modelID, ok := ms.jobToModel[jobID]; ok {
		delete(ms.modelToJob, modelID)
	}
	delete(ms.jobToModel, jobID)
}
