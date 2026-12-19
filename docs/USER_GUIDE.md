# User guide

This guide describes the current workbench, not the future feature list. If a capability is marked unavailable, the application does not yet perform that operation.

## 1. How the workbench operates

The React interface sends requests to the Go application. Go stores metadata in SQLite and supervises the Python worker. Python performs data/model operations and sends progress events back to Go.

The application is local-first. Model files, datasets, and artifacts are stored on the machine unless you choose a remote source such as a Hugging Face repository.

## 2. Models

The Models screen currently supports searching Hugging Face Hub, downloading a selected repository revision, viewing download progress, and requesting cancellation of an active download.

A successful download is stored in the workbench-managed artifacts directory and checksummed. Downloading a model does not mean it is compatible with every pipeline stage. A Transformers checkpoint and a GGUF deployment model are different artifacts.

**Not available yet:** registering arbitrary local models, editing model metadata, running inference, converting to GGUF, or creating quantized variants.

## 3. Datasets

### Register an image folder

1. Open **Datasets** and choose **Register dataset**.
2. Enter a descriptive name and a case/task identifier.
3. Choose **Image folder** and select the folder containing images.
4. Keep the default image and label column settings unless using a manifest.
5. Submit and wait for validation.

### Register a manifest

A manifest can be CSV, JSON, or JSON Lines. Each row must contain an image path and a label. Default column names are `image` and `label`; change them if your file uses different names.

Paths may be absolute or relative to the manifest's directory. Every referenced image must exist.

### Register a Hugging Face dataset

1. Choose **Hugging Face dataset**.
2. Enter its repository ID, such as `organization/dataset-name`.
3. Set the revision (default `main`) and optional subset.
4. Set image/label columns if automatic detection is unsuitable.
5. Submit and wait for validation.

The validator resolves the requested revision to a commit SHA and stores that pinned revision.

### Refresh a dataset

Refreshing creates and validates a new version. Existing experiment configurations continue to reference their original dataset version.

**Important:** dataset validation and dataset preparation are separate operations. The Experiments screen can prepare local folders, manifests, and pinned Hugging Face image datasets. For Hub datasets, preparation downloads/materializes the selected image records into the run's artifact directory using the validated commit revision; the original Hub source is not modified.

## 4. Experiments

The Experiments screen currently saves an input configuration. It does **not** start training, inference, quantization, or evaluation.

1. Validate at least one dataset version.
2. Open **Experiments** and choose **New experiment**.
3. Name the configuration and select its case/task.
4. Choose a validated dataset version.
5. Use native splits if present, or deterministic stratified splitting.
6. For stratified splitting, set train, validation, and test ratios. They must total 1.0 (100%).
7. Choose a non-negative seed.
8. Map every source label to a case label.
9. Set image resize dimensions and normalization.
10. Save the configuration.

A saved configuration does not produce model metrics. Select **Prepare dataset** on the saved configuration to create deterministic split files. The operation supports local image folders, manifests, and pinned Hugging Face image datasets. The run panel shows progress, terminal status, and generated checksummed artifacts. After a successful preparation, select **Run baseline on test split** to send the test images to a llama.cpp server exposing an OpenAI-compatible `/v1` API. Enter the API base URL and, optionally, a model ID; when the ID is blank, the worker uses the first model returned by `/v1/models`.

Baseline inference writes per-image predictions and a provenance manifest. It does not calculate evaluation metrics, train the model, or calibrate its confidence scores. Images are sent to the configured endpoint, so use a trusted local server for private research data. GGUF vision support depends on starting llama.cpp with the matching model and vision projector; this workbench action does not launch or configure the server.

Prepared split files are written under the workbench artifact directory in `experiments/<experiment-id>/<run-id>/dataset/`. The manifest records the split policy, seed, label mapping, and requested image preprocessing settings. The original image files are not modified; a model-specific processor must apply image transformations during inference.

## 5. Overview and Results

Overview displays counts from the local registries. Results currently has an empty state because the workbench does not yet execute model evaluation. Dataset-preparation runs are visible under their experiment configurations, but they are not model-performance results.

## 6. Research safety

This application is a research workbench. The wound-image case study is not validated for clinical use. Never use its outputs to make patient-care decisions. Do not upload identifiable patient data unless you have the required authorization and have followed institutional data-governance requirements.
