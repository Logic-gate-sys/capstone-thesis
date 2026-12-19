# Workbench capability matrix

A screen or configuration field is not evidence that the corresponding computation exists.

Legend: **Implemented** = working code path exists; **Partial** = supporting pieces exist but the end-to-end workflow is incomplete; **Not implemented** = no complete working path exists.

| Area | Status | Current behavior | Remaining work |
| --- | --- | --- | --- |
| Model discovery | Implemented | Search Hugging Face Hub and display candidates. | Better filters, retry UX, and search-state persistence. |
| Model download | Partial | Download a snapshot, report progress, checksum files, request cancellation. | Verify metadata; recover partial files; inspect files and disk usage. |
| Model registry | Partial | SQLite stores downloaded model records. | Register local checkpoints; inspect architecture, license, and variants. |
| Dataset registration | Implemented | Register local image folders, CSV/JSON/JSONL manifests, and Hub datasets. | Browse records/previews; edit source config; remove registry entries/cache safely. |
| Dataset validation and preparation | Partial | Inspect records and fingerprints. The UI can launch preparation for local folders, manifests, and pinned Hugging Face image datasets; Hub images are materialized into the run directory, and deterministic train/validation/test JSONL files, label mapping, preprocessing settings, and checksummed artifacts are persisted per run. | Add leakage/class-balance checks and stronger immutable-source verification. |
| Experiment configuration | Partial | Save dataset version, split policy, ratios, seed, label mapping, and resize dimensions. | Add model, prompt, runtime, task settings, and a complete immutable manifest. |
| Job lifecycle | Partial | Dataset-preparation and baseline-inference runs are persisted with queued/running/succeeded/failed states, progress, checksummed artifacts, and interrupted runs are marked failed on restart (not resumed). Model/dataset jobs still use their existing registries. | Generalize durable jobs, add retry/cancellation for experiment stages, and persist structured logs. |
| Baseline inference | Partial | A prepared test split can be sent to a llama.cpp OpenAI-compatible vision endpoint; predictions and runtime provenance are persisted as run artifacts. | Runtime launch/health UX, cancellation, richer prompt/version controls, and evaluation metrics. |
| LoRA/QLoRA adaptation | Not implemented | Dependencies exist, but no adaptation handler is registered. | Training validation, trainer, adapter artifacts, resume/cancel, provenance. |
| Adapter merge | Not implemented | No merge stage is registered. | Supported-family merge and compatibility checks. |
| GGUF conversion | Not implemented | No conversion handler is registered. | Pinned llama.cpp converter, architecture/projector checks, output verification. |
| Q4/Q8 quantization | Not implemented | No quantization handler is registered. | Generate Q4_K_M and Q8_0, verify outputs, record parameters and tool version. |
| Evaluation | Not implemented | Results screen shows an explicit empty state because no model-evaluation runs exist yet. | Task metrics, confusion matrix, calibration, subgroup metrics, paired predictions, uncertainty. |
| Hardware benchmarking | Not implemented | No benchmark handler is registered. | Device/runtime metadata, latency, throughput, memory, temperature, network evidence. |
| Reports/export | Not implemented | Results export is not backed by report generation. | Export predictions, metrics, human-readable report, and provenance. |
| Documentation/help | Partial | Repository guides and an in-app Help screen are available. | Add contextual help and keep docs in sync with shipped workflows. |

## Acceptance criteria for a complete feature

1. The user can configure and launch it through the workbench.
2. Inputs are validated before execution and invalid input produces a useful error.
3. The job has a durable ID and observable queued/running/terminal states.
4. Progress and logs are structured; cancellation and cleanup are defined.
5. Outputs are stored as artifacts and linked to the run.
6. Inputs, revisions, configuration, software versions, hardware, and code revision are recorded.
7. Automated tests cover success, invalid input, failure, and cancellation where relevant.
8. The UI reads persisted state and never displays invented metrics or sample counts.

## Recommended implementation order

1. Stabilize the worker lifecycle and define a versioned job/run manifest.
2. Add durable run/job/artifact persistence and recovery.
3. Implement baseline inference end to end.
4. Connect Results to real predictions and metrics.
5. Add adaptation and adapter merge.
6. Add GGUF conversion and Q4/Q8 quantization.
7. Add comparative evaluation and hardware benchmarking.
8. Add report export and clean-machine packaging.

Keep the first supported model family and dataset profile narrow until this full path is reproducible.
