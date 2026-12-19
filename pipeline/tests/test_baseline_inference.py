import json
from pathlib import Path

import pytest
from PIL import Image

from pipeline_core.handlers import baseline
from pipeline_core.workers import process_job


def _prepared_test_split(root: Path) -> Path:
    image_path = root / "test.png"
    Image.new("RGB", (10, 10), "white").save(image_path)
    manifest = root / "test.jsonl"
    manifest.write_text(
        json.dumps({"image": str(image_path), "label": "positive"}) + "\n",
        encoding="utf-8",
    )
    return manifest


def test_baseline_uses_llama_cpp_chat_api_and_writes_predictions(tmp_path, monkeypatch):
    manifest = _prepared_test_split(tmp_path)
    calls = []

    class FakeResponse:
        def __init__(self, payload):
            self.payload = payload

        def __enter__(self):
            return self

        def __exit__(self, *_args):
            return False

        def read(self):
            return json.dumps(self.payload).encode()

    def fake_urlopen(request, timeout):
        calls.append(request)
        return FakeResponse({
            "choices": [{
                "message": {
                    "content": json.dumps({
                        "predicted_label": "positive",
                        "confidence": 0.91,
                    }),
                },
            }],
        })

    monkeypatch.setattr(baseline.urllib.request, "urlopen", fake_urlopen)
    events = []
    result = baseline.run_baseline({
        "endpoint": "http://127.0.0.1:8082/v1",
        "model": "qwen-vl",
        "labels": ["negative", "positive"],
        "experiment_id": "exp-1",
        "dataset_version_id": "version-1",
        "prepared_run_id": "run-prep-1",
        "source_revision": "dataset-sha",
        "resize_width": 224,
        "resize_height": 224,
        "normalize_images": True,
        "test_manifest_path": str(manifest),
        "output_dir": str(tmp_path / "baseline"),
    }, emit_fn=lambda *args, **kwargs: events.append((args, kwargs)), job_id="run-1")

    assert len(calls) == 1
    assert calls[0].full_url == "http://127.0.0.1:8082/v1/chat/completions"
    payload = json.loads(calls[0].data)
    image_part = payload["messages"][0]["content"][1]
    assert image_part["image_url"]["url"].startswith("data:image/png;base64,")
    prediction = json.loads((tmp_path / "baseline" / "predictions.jsonl").read_text().strip())
    assert prediction["predicted_label"] == "positive"
    assert prediction["confidence"] == 0.91
    assert prediction["status"] == "ok"
    assert result["summary"]["prediction_count"] == 1
    assert result["summary"]["valid_prediction_count"] == 1
    assert result["summary"]["dataset_version_id"] == "version-1"
    assert result["summary"]["source_revision"] == "dataset-sha"
    assert result["summary"]["preprocessing"]["experiment_resize_settings_applied"] is False
    assert result["summary"]["preprocessing"]["requested_resize_width"] == 224
    assert len(result["artifacts"]) == 2
    assert events[-1][0][0] == "progress"


def test_baseline_resolves_model_from_server_when_model_not_specified(tmp_path, monkeypatch):
    manifest = _prepared_test_split(tmp_path)
    urls = []

    class FakeResponse:
        def __init__(self, payload):
            self.payload = payload

        def __enter__(self):
            return self

        def __exit__(self, *_args):
            return False

        def read(self):
            return json.dumps(self.payload).encode()

    def fake_urlopen(request, timeout):
        urls.append(request.full_url)
        if request.full_url.endswith("/models"):
            return FakeResponse({"data": [{"id": "loaded-qwen-model"}]})
        return FakeResponse({
            "choices": [{"message": {"content": '{"predicted_label":"positive"}'}}],
        })

    monkeypatch.setattr(baseline.urllib.request, "urlopen", fake_urlopen)
    result = baseline.run_baseline({
        "endpoint": "http://localhost:8082/v1",
        "labels": ["positive", "negative"],
        "test_manifest_path": str(manifest),
        "output_dir": str(tmp_path / "baseline"),
    })
    assert urls == [
        "http://localhost:8082/v1/models",
        "http://localhost:8082/v1/chat/completions",
    ]
    assert result["summary"]["model"] == "loaded-qwen-model"


def test_baseline_rejects_invalid_endpoint_before_runtime_request(tmp_path, monkeypatch):
    manifest = _prepared_test_split(tmp_path)
    monkeypatch.setattr(
        baseline.urllib.request, "urlopen",
        lambda *_args, **_kwargs: pytest.fail("runtime must not be called"),
    )
    with pytest.raises(ValueError, match="absolute HTTP"):
        baseline.run_baseline({
            "endpoint": "file:///tmp/model",
            "model": "model",
            "labels": ["positive", "negative"],
            "test_manifest_path": str(manifest),
            "output_dir": str(tmp_path / "baseline"),
        })
    with pytest.raises(ValueError, match="/v1 path"):
        baseline._api_url("http://127.0.0.1:8082", "models")
    with pytest.raises(ValueError, match="Do not embed credentials"):
        baseline._api_url("http://user:secret@127.0.0.1:8082/v1", "models")


def test_baseline_rejects_test_labels_outside_experiment_mapping(tmp_path, monkeypatch):
    manifest = _prepared_test_split(tmp_path)
    row = json.loads(manifest.read_text(encoding="utf-8"))
    row["label"] = "unexpected"
    manifest.write_text(json.dumps(row) + "\n", encoding="utf-8")
    monkeypatch.setattr(
        baseline.urllib.request, "urlopen",
        lambda *_args, **_kwargs: pytest.fail("invalid labels must fail before runtime calls"),
    )
    with pytest.raises(ValueError, match="not in the configured target labels"):
        baseline.run_baseline({
            "endpoint": "http://127.0.0.1:8082/v1",
            "model": "qwen-vl",
            "labels": ["positive", "negative"],
            "test_manifest_path": str(manifest),
            "output_dir": str(tmp_path / "baseline"),
        })


def test_worker_dispatch_emits_baseline_artifacts_before_success(tmp_path, monkeypatch, capsys):
    manifest = _prepared_test_split(tmp_path)

    class FakeResponse:
        def __enter__(self):
            return self

        def __exit__(self, *_args):
            return False

        def read(self):
            return json.dumps({
                "choices": [{
                    "message": {
                        "content": json.dumps({"predicted_label": "positive"}),
                    },
                }],
            }).encode()

    monkeypatch.setattr(baseline.urllib.request, "urlopen", lambda *_args, **_kwargs: FakeResponse())
    process_job(json.dumps({
        "job_id": "baseline-1",
        "action": "run_baseline",
        "config": {
            "endpoint": "http://127.0.0.1:8082/v1",
            "model": "qwen-vl",
            "labels": ["positive", "negative"],
            "test_manifest_path": str(manifest),
            "output_dir": str(tmp_path / "baseline"),
        },
    }))
    events = [json.loads(line) for line in capsys.readouterr().out.splitlines()]
    assert [event["event"] for event in events] == [
        "progress", "progress", "artifact", "artifact", "complete",
    ]
    assert events[-1]["status"] == "success"
