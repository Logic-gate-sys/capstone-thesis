# Developer guide

## Prerequisites

- Go version compatible with `app/go.mod`
- Wails 3 CLI and platform-specific native dependencies
- Node.js and npm
- Python 3.14+ (see `pipeline/pyproject.toml`)
- uv

## Repository layout

- `app/main.go` — Wails entry point and service registration.
- `app/internal/services/` — application use cases exposed to React.
- `app/internal/store/` and `app/internal/db/` — SQLite persistence and schema.
- `app/internal/workers/` — Go process supervisor and JSONL transport.
- `app/frontend/src/` — React screens, components, and Redux state.
- `pipeline/src/main.py` — Python worker entry point.
- `pipeline/src/pipeline_core/handlers/` — action-specific Python handlers.
- `pipeline/tests/` — Python tests.

## Setup

From the repository root:

```bash
cd pipeline
uv sync
cd ../app
task build:frontend
```

For desktop development, run from `app/`:

```bash
task dev
```

The Go worker starts Python with `uv run --no-sync python src/main.py` from the `pipeline/` directory. Synchronize the Python environment before starting the desktop application.

## Tests

Python:

```bash
cd pipeline
uv run pytest
```

Go:

```bash
cd app
go test ./...
```

Frontend:

```bash
cd app/frontend
npm test
npm run build
```

Check `app/frontend/package.json` for the actual available scripts; do not assume a script exists if it is not defined.

## Architecture boundaries

1. React calls generated Wails bindings only.
2. Go validates requests, persists metadata, creates job payloads, and owns process lifecycle.
3. Python reads one JSON object per stdin line and writes one JSON event per stdout line.
4. Large files live on disk. SQLite stores metadata and references, not model weights.
5. Worker stdout is reserved for protocol messages. Diagnostics belong on stderr.

Keep model-specific work in Python handlers and application orchestration in Go services. Do not call Python directly from React.

## Adding a worker action

1. Define its action name in `app/internal/events/events.go`.
2. Add a focused Python handler under `pipeline/src/pipeline_core/handlers/`.
3. Register it in `ACTION_HANDLERS` in `pipeline/src/pipeline_core/workers.py` and route it to the appropriate executor in `pipeline/src/main.py`.
4. Define and validate a stable input manifest.
5. Emit structured progress, artifact, completion, and error events.
6. Add a Go service method to validate and enqueue the job.
7. Persist job/run lifecycle and connect worker events to the store.
8. Expose the method through Wails and consume its generated binding in React.
9. Test success, invalid input, failure, and cancellation/recovery where relevant.
10. Update the capability matrix and user guide in the same change.

## Contribution expectations

- Prefer small, focused modules and explicit interfaces.
- Never add hard-coded sample metrics or fabricated runtime status to production UI.
- Use stable identifiers for jobs, experiments, dataset versions, and artifacts.
- Do not silently swallow worker errors or discard events without recording the consequence.
- Pin external tool versions where reproducibility requires it.
- A feature is not complete until it is tested and documented from the user's perspective.
