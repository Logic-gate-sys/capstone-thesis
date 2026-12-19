import base64
import hashlib
import io
import json
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any, Callable

from PIL import Image


DEFAULT_PROMPT = (
    "You are performing a research image-classification task. Inspect the image and "
    "choose exactly one label from the allowed labels. Return only a JSON object with "
    'the keys "predicted_label" and "confidence". Confidence must be a number from 0 to 1. '
    "Do not include markdown or any additional keys."
)


def _api_url(endpoint: str, resource: str) -> str:
    parsed = urllib.parse.urlparse(endpoint.strip())
    if parsed.scheme not in {"http", "https"} or not parsed.netloc:
        raise ValueError("Runtime endpoint must be an absolute HTTP(S) URL.")
    if parsed.query or parsed.fragment:
        raise ValueError("Runtime endpoint must not contain a query string or fragment.")
    if parsed.username or parsed.password:
        raise ValueError("Do not embed credentials in the runtime endpoint URL.")
    if not parsed.path.rstrip("/").endswith("/v1"):
        raise ValueError("Runtime endpoint must include the OpenAI-compatible /v1 path.")
    return endpoint.rstrip("/") + "/" + resource.lstrip("/")


def _request_json(url: str, payload: dict[str, Any] | None = None) -> dict[str, Any]:
    data = None if payload is None else json.dumps(payload).encode("utf-8")
    request = urllib.request.Request(
        url,
        data=data,
        headers={"Accept": "application/json", **({"Content-Type": "application/json"} if data else {})},
        method="POST" if data else "GET",
    )
    try:
        with urllib.request.urlopen(request, timeout=180) as response:
            decoded = json.loads(response.read().decode("utf-8"))
    except urllib.error.HTTPError as error:
        detail = error.read().decode("utf-8", errors="replace")[:1000]
        raise RuntimeError(f"llama.cpp server returned HTTP {error.code}: {detail}") from error
    except urllib.error.URLError as error:
        raise RuntimeError(f"Could not reach the llama.cpp server: {error.reason}") from error
    if not isinstance(decoded, dict):
        raise RuntimeError("Runtime returned an invalid JSON response.")
    return decoded


def _resolve_model(endpoint: str, requested_model: str) -> str:
    if requested_model.strip():
        return requested_model.strip()
    response = _request_json(_api_url(endpoint, "models"))
    models = response.get("data")
    if not isinstance(models, list) or not models or not isinstance(models[0], dict):
        raise RuntimeError("No model is currently exposed by the configured runtime.")
    model_id = str(models[0].get("id") or "").strip()
    if not model_id:
        raise RuntimeError("The runtime model list did not include a model ID.")
    return model_id


def _extract_content(response: dict[str, Any]) -> str:
    try:
        content = response["choices"][0]["message"]["content"]
    except (KeyError, IndexError, TypeError) as error:
        raise RuntimeError("Runtime response did not contain a chat completion.") from error
    if isinstance(content, str):
        return content.strip()
    if isinstance(content, list):
        return "".join(
            str(part.get("text") or "")
            for part in content
            if isinstance(part, dict) and part.get("type") == "text"
        ).strip()
    raise RuntimeError("Runtime returned an unsupported message content format.")


def _parse_prediction(content: str, allowed_labels: set[str]) -> tuple[str | None, float | None, str]:
    candidate = content.strip()
    if candidate.startswith("```"):
        candidate = candidate.strip("`")
        if candidate.lower().startswith("json"):
            candidate = candidate[4:].strip()
    try:
        parsed = json.loads(candidate)
    except json.JSONDecodeError:
        return None, None, "invalid_json"
    if not isinstance(parsed, dict):
        return None, None, "invalid_json"
    label = str(parsed.get("predicted_label", parsed.get("label", ""))).strip()
    if label not in allowed_labels:
        return None, None, "unknown_label"
    confidence_value = parsed.get("confidence")
    confidence = None
    if isinstance(confidence_value, (int, float)) and not isinstance(confidence_value, bool):
        if 0 <= float(confidence_value) <= 1:
            confidence = float(confidence_value)
    return label, confidence, "ok"


def run_baseline(config: dict[str, Any], emit_fn: Callable[..., None] | None = None, job_id: str = "") -> dict[str, Any]:
    endpoint = str(config.get("endpoint") or "").strip()
    test_manifest = Path(str(config.get("test_manifest_path") or "")).expanduser().resolve()
    output_dir_value = str(config.get("output_dir") or "").strip()
    requested_model = str(config.get("model") or "")
    if not endpoint:
        raise ValueError("A llama.cpp OpenAI-compatible API endpoint is required.")
    if not output_dir_value:
        raise ValueError("An output directory is required.")
    output_dir = Path(output_dir_value).expanduser().resolve()
    if not test_manifest.is_file():
        raise ValueError(f"Prepared test split does not exist: {test_manifest}")
    output_dir.mkdir(parents=True, exist_ok=True)
    model = _resolve_model(endpoint, requested_model)
    allowed_labels = {str(label).strip() for label in config.get("labels", []) if str(label).strip()}
    if len(allowed_labels) < 2:
        raise ValueError("At least two target labels are required for classification.")

    with test_manifest.open("r", encoding="utf-8") as source:
        record_count = sum(1 for line in source if line.strip())
    if record_count == 0:
        raise ValueError("The prepared test split contains no records.")
    predictions_path = output_dir / "predictions.jsonl"
    temporary_path = output_dir / "predictions.jsonl.tmp"
    prompt = str(config.get("prompt") or DEFAULT_PROMPT)
    started = time.perf_counter()
    valid_count = 0
    error_counts: dict[str, int] = {}
    total_latency_ms = 0.0

    try:
        with temporary_path.open("w", encoding="utf-8") as output:
            with test_manifest.open("r", encoding="utf-8") as source:
                index = 0
                for line_number, line in enumerate(source, start=1):
                    if not line.strip():
                        continue
                    index += 1
                    try:
                        row = json.loads(line)
                    except json.JSONDecodeError as error:
                        raise ValueError(f"Prepared test split has invalid JSON on line {line_number}.") from error
                    if not isinstance(row, dict):
                        raise ValueError(f"Prepared test record on line {line_number} must be a JSON object.")
                    image_path = Path(str(row.get("image") or "")).expanduser().resolve()
                    if not image_path.is_file():
                        raise ValueError(f"Test record {index} references a missing image: {image_path}")
                    true_label = str(row.get("label") or "").strip()
                    if not true_label:
                        raise ValueError(f"Test record {index} has no ground-truth label.")
                    if true_label not in allowed_labels:
                        raise ValueError(f"Test record {index} label {true_label!r} is not in the configured target labels.")
                    try:
                        with Image.open(image_path) as source_image:
                            image_buffer = io.BytesIO()
                            source_image.convert("RGB").save(image_buffer, format="PNG")
                    except Exception as error:
                        raise ValueError(f"Cannot prepare test image {image_path}: {error}") from error
                    image_data = base64.b64encode(image_buffer.getvalue()).decode("ascii")
                    request_payload = {
                        "model": model,
                        "messages": [{
                            "role": "user",
                            "content": [
                                {"type": "text", "text": prompt + "\nAllowed labels: " + ", ".join(sorted(allowed_labels))},
                                {"type": "image_url", "image_url": {"url": f"data:image/png;base64,{image_data}"}},
                            ],
                        }],
                        "temperature": 0,
                        "max_tokens": 128,
                    }
                    request_started = time.perf_counter()
                    response = _request_json(_api_url(endpoint, "chat/completions"), request_payload)
                    latency_ms = (time.perf_counter() - request_started) * 1000
                    total_latency_ms += latency_ms
                    raw_output = _extract_content(response)
                    predicted_label, confidence, status = _parse_prediction(raw_output, allowed_labels)
                    if status == "ok":
                        valid_count += 1
                    else:
                        error_counts[status] = error_counts.get(status, 0) + 1
                    output.write(json.dumps({
                        "image": str(image_path),
                        "true_label": true_label,
                        "predicted_label": predicted_label,
                        "confidence": confidence,
                        "status": status,
                        "latency_ms": round(latency_ms, 2),
                        "raw_output": raw_output,
                    }, ensure_ascii=False) + "\n")
                    output.flush()
                    if emit_fn is not None:
                        emit_fn("progress", job_id, phase="baseline_inference",
                                progress=index / record_count,
                                message=f"Processed {index:,} of {record_count:,} test images.")
        temporary_path.replace(predictions_path)
    except Exception:
        temporary_path.unlink(missing_ok=True)
        raise

    digest = hashlib.sha256()
    with predictions_path.open("rb") as predictions_file:
        for chunk in iter(lambda: predictions_file.read(1024 * 1024), b""):
            digest.update(chunk)
    checksum = digest.hexdigest()
    summary = {
        "stage": "baseline_inference",
        "experiment_id": str(config.get("experiment_id") or ""),
        "dataset_version_id": str(config.get("dataset_version_id") or ""),
        "prepared_run_id": str(config.get("prepared_run_id") or ""),
        "source_revision": str(config.get("source_revision") or ""),
        "runtime": "llama.cpp OpenAI-compatible API",
        "endpoint": endpoint,
        "model": model,
        "prompt": prompt,
        "input_image_encoding": "Each source image is encoded as RGB PNG in memory; source files are not modified.",
        "test_manifest": str(test_manifest),
        "prediction_count": record_count,
        "valid_prediction_count": valid_count,
        "invalid_prediction_count": record_count - valid_count,
        "invalid_prediction_reasons": error_counts,
        "mean_latency_ms": round(total_latency_ms / record_count, 2),
        "elapsed_seconds": round(time.perf_counter() - started, 3),
        "predictions_checksum": checksum,
        "preprocessing": {
            "processor": "llama.cpp server vision pipeline",
            "experiment_resize_settings_applied": False,
            "requested_resize_width": config.get("resize_width"),
            "requested_resize_height": config.get("resize_height"),
            "requested_normalize_images": config.get("normalize_images"),
            "note": "Saved resize/normalization settings are metadata only in this baseline runner; the server applies its model-specific vision preprocessing.",
        },
        "confidence_semantics": "Model-reported confidence; not calibrated.",
        "note": "Predictions only. This stage does not calculate evaluation metrics.",
    }
    summary_path = output_dir / "baseline_manifest.json"
    summary_path.write_text(json.dumps(summary, indent=2) + "\n", encoding="utf-8")

    return {
        "summary": summary,
        "artifacts": [
            {"kind": "baseline_predictions", "path": str(predictions_path),
             "checksum": checksum, "record_count": record_count},
            {"kind": "baseline_manifest", "path": str(summary_path),
             "checksum": hashlib.sha256(summary_path.read_bytes()).hexdigest(),
             "record_count": record_count},
        ],
    }


def handle_run_baseline(job_id: str, config: dict[str, Any], emit_fn) -> None:
    emit_fn("progress", job_id, phase="runtime_check", progress=0.02,
            message="Connecting to the configured llama.cpp runtime.")
    result = run_baseline(config, emit_fn=emit_fn, job_id=job_id)
    for artifact in result["artifacts"]:
        emit_fn("artifact", job_id, **artifact)
    emit_fn("complete", job_id, status="success",
            metadata=result["summary"],
            message=f"Generated {result['summary']['prediction_count']:,} baseline predictions.")
