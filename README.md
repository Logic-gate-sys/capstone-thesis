# Local Model Research Workbench

A local-first desktop workbench for running reproducible experiments with open-weight machine-learning models. The first research profile studies wound-infection triage from photographs; the application is intended to support other image-based research tasks through configurable datasets and task definitions.

> **Project status:** active research prototype. The current desktop application supports model discovery/download, dataset registration/validation, dataset preparation, and zero-shot baseline inference through a separately running llama.cpp OpenAI-compatible vision endpoint. It does **not yet** execute adaptation → conversion → quantization → evaluation. The Results screen is reserved for evaluation reports; baseline predictions are stored as experiment artifacts. See [the capability matrix](docs/CAPABILITIES.md) before relying on any feature.

## Intended workflow

1. Register and validate a dataset.
2. Pin a dataset revision and create reproducible train/validation/test splits.
3. Register or download a model checkpoint.
4. Run a frozen baseline.
5. Adapt the checkpoint with LoRA/QLoRA and preserve the adapter/configuration.
6. Convert a supported checkpoint to GGUF.
7. Produce Q4 and Q8 deployment variants.
8. Evaluate and compare source, adapted, Q4, and Q8 variants.
9. Benchmark the target machine (latency, throughput, memory, temperature, and network activity).
10. Export metrics, predictions, reports, and provenance.

The workbench should make each stage inspectable and repeatable. It must not imply that a stage ran when it did not.

## Current implemented capabilities

- Search the Hugging Face Hub for model candidates.
- Download a model snapshot and calculate a checksum.
- Track model download state in SQLite and request cancellation.
- Register local image folders, CSV/JSON/JSONL manifests, and Hugging Face datasets.
- Inspect dataset records, labels, image paths, split metadata, source revision, and fingerprint.
- Store validated dataset versions.
- Save experiment input configurations, including split policy, seed, label mapping, and image preprocessing dimensions.
- Prepare local-folder and manifest datasets into deterministic split JSONL artifacts, with persisted run state and checksums.
- Run Go and Python tests covering portions of the model and dataset workflows.

The experiment screen saves configurations, prepares datasets, and can launch baseline inference against an already-running llama.cpp server. It does not launch or configure the model server, train models, or calculate evaluation metrics.

## Architecture

- **Wails 3** provides the desktop shell and typed Go bindings.
- **React + TypeScript** renders the interface.
- **Redux Toolkit** holds frontend state.
- **Go** owns application services, SQLite persistence, filesystem access, and Python process supervision.
- **Python** provides the model/data execution layer through a newline-delimited JSON (JSONL) worker protocol.
- **llama.cpp** is the supported baseline inference runtime through its OpenAI-compatible chat API; conversion and quantization are still planned.

The UI talks to Go; Go supervises Python. The frontend must not call Python directly.

```text
capstone-thesis/
├── app/                 # Wails desktop application
│   ├── frontend/        # React + TypeScript UI
│   └── internal/        # Go services, stores, worker, SQLite
├── pipeline/            # Python worker and pipeline core
├── docs/                # User, developer, and capability documentation
├── captstone-baseline.ipynb
└── README.md
```

## Get started

Read [the developer setup guide](docs/DEVELOPMENT.md) for prerequisites and exact commands. Read [the user guide](docs/USER_GUIDE.md) for the current screens and workflow.

The current pipeline requires Python 3.14+ and uv. The Go worker starts Python with `uv run --no-sync python src/main.py` from the `pipeline/` directory, so synchronize the environment before launching the desktop app.

## Research integrity and safety

Every reported metric must be traceable to the model revision, dataset version/split, prompt, preprocessing, runtime, hardware, code revision, and experiment configuration. Do not treat UI placeholders, smoke tests, or unverified outputs as thesis results.

The wound-care profile is a research case study, not a medical device or clinical decision-support system. Outputs must not be used to diagnose, triage, or treat patients.

## Documentation

- [User guide](docs/USER_GUIDE.md) — what each screen does and how to use implemented features.
- [Capability matrix](docs/CAPABILITIES.md) — implemented, partial, and not-yet-implemented work.
- [Developer guide](docs/DEVELOPMENT.md) — setup, architecture, tests, and contribution workflow.
- [Worker protocol](docs/WORKER_PROTOCOL.md) — Go/Python JSONL contract and event semantics.

## Next engineering priority

Complete the runtime launch/health and cancellation experience for baseline inference, then add evaluation metrics and model adaptation as explicit, tested pipeline stages. The current baseline runner deliberately targets an already-running llama.cpp server so the GGUF model and matching vision projector remain the user's responsibility.
