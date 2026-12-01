
CREATE TABLE IF NOT EXISTS models (
    id TEXT PRIMARY KEY,
    repo_id TEXT NOT NULL,
    revision TEXT,
    family TEXT NOT NULL DEFAULT 'qwen-vl',
    format TEXT NOT NULL DEFAULT 'hf-checkpoint',
    local_path TEXT NOT NULL,
    checksum TEXT,
    status TEXT NOT NULL DEFAULT 'downloading', -- downloading | cancelling | cancelled | ready | failed
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS datasets (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    case_name TEXT NOT NULL,
    source_type TEXT NOT NULL,
    source_uri TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS dataset_versions (
    id TEXT PRIMARY KEY,
    dataset_id TEXT NOT NULL,
    version_label TEXT NOT NULL,
    source_revision TEXT NOT NULL DEFAULT '',
    source_config_json TEXT NOT NULL DEFAULT '{}',
    metadata_json TEXT NOT NULL DEFAULT '{}',
    fingerprint TEXT NOT NULL DEFAULT '',
    validation_status TEXT NOT NULL DEFAULT 'validating',
    validation_error TEXT NOT NULL DEFAULT '',
    job_id TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE(dataset_id, version_label),
    FOREIGN KEY(dataset_id) REFERENCES datasets(id)
);

CREATE INDEX IF NOT EXISTS idx_dataset_versions_dataset
    ON dataset_versions(dataset_id, created_at DESC);

CREATE TABLE IF NOT EXISTS experiments (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    case_name TEXT NOT NULL,
    dataset_version_id TEXT NOT NULL,
    config_json TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY(dataset_version_id) REFERENCES dataset_versions(id)
);

CREATE INDEX IF NOT EXISTS idx_experiments_created
    ON experiments(created_at DESC);
