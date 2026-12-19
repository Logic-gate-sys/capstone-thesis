# Python worker protocol

## Transport

Go starts the Python process from the `pipeline/` directory:

```bash
uv run --no-sync python src/main.py
```

Communication uses newline-delimited JSON (JSONL). Go writes one JSON object plus a newline to stdin. Python reads each line and writes one JSON event plus a newline to stdout. Diagnostics go to stderr; the Go process forwards them as log events. Do not use stdout for debug prints.

## Job envelope

```json
{
  "job_id": "unique-job-id",
  "action": "inspect_dataset",
  "config": {
    "source_type": "local_folder",
    "source_uri": "/data/images",
    "revision": "local",
    "config": {}
  }
}
```

The action-specific `config` is a JSON object. Handlers must validate required fields and return a useful error for invalid input.

## Events

Every event includes `event` and `job_id`. Depending on the action, it may include:

- `progress` — phase, optional percentage/byte counts, and a human-readable message;
- `search_results` — model candidates;
- `artifact` — artifact type, path, checksum, and metadata;
- `complete` — terminal status and result metadata;
- `error` — failure message; or
- `log` — diagnostic text forwarded from stderr.

Example completion:

```json
{
  "event": "complete",
  "job_id": "inspect-123",
  "status": "success",
  "source_revision": "local",
  "metadata": {
    "record_count": 100,
    "labels": [],
    "splits": [],
    "image_column": "image",
    "label_column": "label",
    "fingerprint": "..."
  }
}
```

## Registered actions today

- `search_models`
- `download_model`
- `inspect_dataset`
- `prepare_dataset` — materializes a validated local image folder, CSV/JSON/JSONL manifest, or pinned Hugging Face image dataset into split JSONL files and emits checksummed artifact events.
- `run_baseline` — sends prepared test images to a configured llama.cpp OpenAI-compatible chat-completions endpoint and emits checksummed prediction/manifest artifacts.

The Go model service also sends `cancel_download`, which the Python main loop handles. The `prepare_dataset` action is exposed through the Experiments screen for local folders, manifests, and pinned Hugging Face datasets; Hub image files are materialized into the run directory and their aggregate checksum is recorded in the manifest. It emits artifact events before its successful completion event. `run_baseline` is registered for prepared test splits and records predictions without calculating evaluation metrics. Adaptation, conversion, quantization, evaluation, and benchmarking are not registered actions yet.

## Cancellation

Cancellation is cooperative. The Python main loop receives `cancel_download`, finds the active cancellation event, and signals the download handler. The handler checks that event during progress reporting and raises `DownloadCancelled`. A request can be rejected if the job is no longer active.

Do not report a job as cancelled until a terminal cancellation event is received and persisted.

## Reliability work still required

This is an early protocol, not a durable job system. Before adding long-running experiment stages, add a protocol version, action-specific schemas, explicit queued/started/heartbeat/terminal events, stable progress semantics, artifact manifests, cancellation acknowledgement/cleanup, retry/idempotency rules, and restart recovery.
