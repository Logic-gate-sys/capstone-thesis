package store

import (
	"database/sql"
	"fmt"
)

type RunStatus string

const (
	RunQueued    RunStatus = "queued"
	RunRunning   RunStatus = "running"
	RunSucceeded RunStatus = "succeeded"
	RunFailed    RunStatus = "failed"
)

type ExperimentArtifact struct {
	ID          string `json:"id"`
	RunID       string `json:"run_id"`
	Kind        string `json:"kind"`
	Path        string `json:"path"`
	Checksum    string `json:"checksum"`
	RecordCount int    `json:"record_count"`
	CreatedAt   string `json:"created_at"`
}

type ExperimentRun struct {
	ID           string               `json:"id"`
	ExperimentID string               `json:"experiment_id"`
	JobID        string               `json:"job_id"`
	Status       RunStatus            `json:"status"`
	Progress     float64              `json:"progress"`
	Phase        string               `json:"phase"`
	Message      string               `json:"message"`
	OutputDir    string               `json:"output_dir"`
	Error        string               `json:"error"`
	CreatedAt    string               `json:"created_at"`
	StartedAt    string               `json:"started_at"`
	CompletedAt  string               `json:"completed_at"`
	Artifacts    []ExperimentArtifact `json:"artifacts"`
}

type RunStore struct {
	db *sql.DB
}

func NewRunStore(db *sql.DB) *RunStore {
	return &RunStore{db: db}
}

func (s *RunStore) CreateRun(run ExperimentRun) error {
	_, err := s.db.Exec(
		`INSERT INTO experiment_runs
		(id, experiment_id, job_id, status, progress, phase, message, output_dir)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
		run.ID, run.ExperimentID, run.JobID, run.Status, run.Progress,
		run.Phase, run.Message, run.OutputDir,
	)
	if err != nil {
		return fmt.Errorf("create experiment run: %w", err)
	}
	return nil
}

func (s *RunStore) UpdateProgress(runID, phase, message string, progress float64) error {
	if progress < 0 || progress > 1 {
		return fmt.Errorf("run progress must be between 0 and 1")
	}
	result, err := s.db.Exec(
		`UPDATE experiment_runs SET status = ?, phase = ?, message = ?, progress = ?,
		 started_at = COALESCE(started_at, CURRENT_TIMESTAMP)
		WHERE id = ? AND status IN (?, ?)`,
		RunRunning, phase, message, progress, runID, RunQueued, RunRunning,
	)
	if err != nil {
		return fmt.Errorf("update experiment run progress: %w", err)
	}
	return requireUpdatedRow(result)
}

func (s *RunStore) AddArtifact(artifact ExperimentArtifact) error {
	_, err := s.db.Exec(
		`INSERT INTO experiment_artifacts
		(id, run_id, kind, path, checksum, record_count)
		VALUES (?, ?, ?, ?, ?, ?)`,
		artifact.ID, artifact.RunID, artifact.Kind, artifact.Path,
		artifact.Checksum, artifact.RecordCount,
	)
	if err != nil {
		return fmt.Errorf("save experiment artifact: %w", err)
	}
	return nil
}

func (s *RunStore) CompleteRun(runID, message string) error {
	result, err := s.db.Exec(
		`UPDATE experiment_runs SET status = ?, phase = 'complete', message = ?,
		 progress = 1, error = '', completed_at = CURRENT_TIMESTAMP,
		 started_at = COALESCE(started_at, CURRENT_TIMESTAMP)
		WHERE id = ? AND status IN (?, ?)`,
		RunSucceeded, message, runID, RunQueued, RunRunning,
	)
	if err != nil {
		return fmt.Errorf("complete experiment run: %w", err)
	}
	return requireUpdatedRow(result)
}

func (s *RunStore) FailRun(runID, message string) error {
	result, err := s.db.Exec(
		`UPDATE experiment_runs SET status = ?, phase = 'failed', error = ?,
		 message = ?, completed_at = CURRENT_TIMESTAMP
		WHERE id = ? AND status IN (?, ?)`,
		RunFailed, message, message, runID, RunQueued, RunRunning,
	)
	if err != nil {
		return fmt.Errorf("fail experiment run: %w", err)
	}
	return requireUpdatedRow(result)
}

func (s *RunStore) FailInterruptedRuns() error {
	_, err := s.db.Exec(
		`UPDATE experiment_runs SET status = ?, phase = 'interrupted',
		 error = 'The application closed before this run completed.',
		 message = 'Run interrupted by application shutdown.',
		 completed_at = CURRENT_TIMESTAMP
		WHERE status IN (?, ?)`,
		RunFailed, RunQueued, RunRunning,
	)
	if err != nil {
		return fmt.Errorf("recover interrupted experiment runs: %w", err)
	}
	return nil
}

func (s *RunStore) GetRunByJobID(jobID string) (ExperimentRun, error) {
	var run ExperimentRun
	err := s.db.QueryRow(
		`SELECT id, experiment_id, job_id, status, progress, phase, message,
		 output_dir, error, created_at, COALESCE(started_at, ''),
		 COALESCE(completed_at, '')
		FROM experiment_runs WHERE job_id = ?`,
		jobID,
	).Scan(
		&run.ID, &run.ExperimentID, &run.JobID, &run.Status, &run.Progress,
		&run.Phase, &run.Message, &run.OutputDir, &run.Error, &run.CreatedAt,
		&run.StartedAt, &run.CompletedAt,
	)
	if err != nil {
		return ExperimentRun{}, err
	}
	return run, nil
}

func (s *RunStore) ListRuns(experimentID string) ([]ExperimentRun, error) {
	rows, err := s.db.Query(
		`SELECT id, experiment_id, job_id, status, progress, phase, message,
		 output_dir, error, created_at, COALESCE(started_at, ''),
		 COALESCE(completed_at, '')
		FROM experiment_runs WHERE experiment_id = ?
		ORDER BY created_at DESC, id DESC`,
		experimentID,
	)
	if err != nil {
		return nil, fmt.Errorf("list experiment runs: %w", err)
	}

	var runs []ExperimentRun
	for rows.Next() {
		var run ExperimentRun
		if err := rows.Scan(
			&run.ID, &run.ExperimentID, &run.JobID, &run.Status, &run.Progress,
			&run.Phase, &run.Message, &run.OutputDir, &run.Error, &run.CreatedAt,
			&run.StartedAt, &run.CompletedAt,
		); err != nil {
			_ = rows.Close()
			return nil, fmt.Errorf("scan experiment run: %w", err)
		}
		runs = append(runs, run)
	}
	if err := rows.Err(); err != nil {
		_ = rows.Close()
		return nil, err
	}
	if err := rows.Close(); err != nil {
		return nil, fmt.Errorf("close experiment run rows: %w", err)
	}

	// Load child artifacts only after closing the parent cursor. This avoids
	// holding a SQLite connection while issuing nested queries on the pool.
	for i := range runs {
		runs[i].Artifacts, err = s.listArtifacts(runs[i].ID)
		if err != nil {
			return nil, err
		}
	}
	return runs, nil
}

func (s *RunStore) HasActiveRun(experimentID string) (bool, error) {
	var count int
	err := s.db.QueryRow(
		`SELECT COUNT(*) FROM experiment_runs
		WHERE experiment_id = ? AND status IN (?, ?)`,
		experimentID, RunQueued, RunRunning,
	).Scan(&count)
	return count > 0, err
}

func (s *RunStore) listArtifacts(runID string) ([]ExperimentArtifact, error) {
	rows, err := s.db.Query(
		`SELECT id, run_id, kind, path, checksum, record_count, created_at
		FROM experiment_artifacts WHERE run_id = ? ORDER BY created_at, id`,
		runID,
	)
	if err != nil {
		return nil, fmt.Errorf("list experiment artifacts: %w", err)
	}
	defer rows.Close()
	var artifacts []ExperimentArtifact
	for rows.Next() {
		var artifact ExperimentArtifact
		if err := rows.Scan(
			&artifact.ID, &artifact.RunID, &artifact.Kind, &artifact.Path,
			&artifact.Checksum, &artifact.RecordCount, &artifact.CreatedAt,
		); err != nil {
			return nil, fmt.Errorf("scan experiment artifact: %w", err)
		}
		artifacts = append(artifacts, artifact)
	}
	return artifacts, rows.Err()
}
