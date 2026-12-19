import json
from pathlib import Path

import pytest
from PIL import Image

from pipeline_core.handlers.preparation import prepare_dataset
from pipeline_core.workers import process_job


def _image(path: Path) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    Image.new("RGB", (8, 8), "white").save(path)


def test_stratified_preparation_is_reproducible_and_maps_labels(tmp_path):
    source = tmp_path / "images"
    for label in ("healthy", "infected"):
        for index in range(5):
            _image(source / label / f"{index}.png")

    config = {
        "source_type": "local_folder",
        "source_uri": str(source),
        "experiment_id": "exp-1",
        "dataset_version_id": "dsv-1",
        "source_revision": "local",
        "split_policy": "stratified",
        "train_ratio": 0.6,
        "validation_ratio": 0.2,
        "test_ratio": 0.2,
        "seed": 19,
        "label_mapping": {"healthy": "negative", "infected": "positive"},
        "output_dir": str(tmp_path / "prepared"),
    }
    first = prepare_dataset(config)
    first_files = {
        name: (tmp_path / "prepared" / f"{name}.jsonl").read_text()
        for name in ("train", "validation", "test")
    }
    second = prepare_dataset(config)
    second_files = {
        name: (tmp_path / "prepared" / f"{name}.jsonl").read_text()
        for name in ("train", "validation", "test")
    }

    assert first["summary"]["record_count"] == 10
    assert first["summary"]["experiment_id"] == "exp-1"
    assert first["summary"]["dataset_version_id"] == "dsv-1"
    assert first["summary"]["source_revision"] == "local"
    assert first["summary"]["split_counts"] == {
        "train": 6, "validation": 2, "test": 2,
    }
    assert first_files == second_files
    rows = [json.loads(line) for line in first_files["train"].splitlines()]
    assert {row["label"] for row in rows} == {"negative", "positive"}
    assert {row["source_label"] for row in rows} == {"healthy", "infected"}
    assert all(Path(row["image"]).is_file() for row in rows)
    assert all(item["checksum"] for item in first["artifacts"])


def test_native_preparation_rejects_records_without_split(tmp_path):
    source = tmp_path / "images"
    _image(source / "healthy" / "one.png")

    with pytest.raises(ValueError, match="one or more records have no split"):
        prepare_dataset({
            "source_type": "local_folder",
            "source_uri": str(source),
            "split_policy": "native",
            "label_mapping": {"healthy": "healthy"},
            "output_dir": str(tmp_path / "prepared"),
        })


def test_manifest_preparation_resolves_relative_image_paths(tmp_path):
    image = tmp_path / "images" / "one.png"
    _image(image)
    manifest = tmp_path / "dataset.jsonl"
    manifest.write_text(
        json.dumps({"file": "images/one.png", "category": "infected", "fold": "train"}) + "\n",
        encoding="utf-8",
    )
    result = prepare_dataset({
        "source_type": "manifest",
        "source_uri": str(manifest),
        "dataset_config": {
            "image_column": "file", "label_column": "category", "split_column": "fold",
        },
        "split_policy": "native",
        "label_mapping": {"infected": "positive"},
        "output_dir": str(tmp_path / "prepared"),
    })
    row = json.loads((tmp_path / "prepared" / "train.jsonl").read_text().strip())
    assert row["image"] == str(image.resolve())
    assert result["summary"]["split_counts"]["train"] == 1


def test_preparation_rejects_incomplete_label_mapping(tmp_path):
    source = tmp_path / "images"
    _image(source / "healthy" / "one.png")
    with pytest.raises(ValueError, match="Missing label mapping"):
        prepare_dataset({
            "source_type": "local_folder", "source_uri": str(source),
            "split_policy": "stratified", "label_mapping": {},
            "output_dir": str(tmp_path / "prepared"),
        })


def test_worker_dispatch_emits_artifacts_before_success(tmp_path, capsys):
    source = tmp_path / "images"
    _image(source / "train" / "healthy" / "one.png")
    process_job(json.dumps({
        "job_id": "prepare-1",
        "action": "prepare_dataset",
        "config": {
            "source_type": "local_folder", "source_uri": str(source),
            "split_policy": "native", "label_mapping": {"healthy": "healthy"},
            "output_dir": str(tmp_path / "prepared"),
        },
    }))

    events = [json.loads(line) for line in capsys.readouterr().out.splitlines()]
    assert [event["event"] for event in events] == [
        "progress", "artifact", "artifact", "artifact", "artifact", "complete",
    ]
    assert events[-1]["job_id"] == "prepare-1"
    assert events[-1]["status"] == "success"

def test_preparation_rejects_source_changed_after_validation(tmp_path):
    source = tmp_path / "images"
    _image(source / "healthy" / "one.png")

    with pytest.raises(ValueError, match="Dataset source changed after validation"):
        prepare_dataset({
            "source_type": "local_folder",
            "source_uri": str(source),
            "expected_fingerprint": "stale-fingerprint",
            "split_policy": "stratified",
            "label_mapping": {"healthy": "healthy"},
            "output_dir": str(tmp_path / "prepared"),
        })


def test_huggingface_preparation_materializes_pinned_image_splits(tmp_path, monkeypatch):
    from hashlib import sha256
    from types import SimpleNamespace
    from pipeline_core.handlers import preparation

    class FakeSplit(list):
        features = {
            "image": SimpleNamespace(),
            "label": SimpleNamespace(int2str=lambda value: {0: "healthy", 1: "infected"}[value]),
        }

    source_image = Image.new("RGB", (12, 10), "white")
    loaded = {
        "train": FakeSplit([{"image": source_image.copy(), "label": 0}]),
        "test": FakeSplit([{"image": source_image.copy(), "label": 1}]),
    }
    calls = []
    def fake_load_dataset(repo_id, **kwargs):
        calls.append((repo_id, kwargs))
        return loaded

    monkeypatch.setattr(preparation, "load_dataset", fake_load_dataset)
    revision = "a" * 40
    expected = sha256(f"org/wounds\0{revision}\0default".encode()).hexdigest()
    output = tmp_path / "prepared"
    result = prepare_dataset({
        "source_type": "huggingface",
        "source_uri": "org/wounds",
        "source_revision": revision,
        "expected_fingerprint": expected,
        "dataset_config": {
            "subset": "default", "image_column": "image", "label_column": "label",
        },
        "split_policy": "native",
        "label_mapping": {"healthy": "negative", "infected": "positive"},
        "output_dir": str(output),
    })

    assert calls == [("org/wounds", {"revision": revision, "name": "default"})]
    assert result["summary"]["split_counts"] == {"train": 1, "validation": 0, "test": 1}
    train = json.loads((output / "train.jsonl").read_text().strip())
    test_row = json.loads((output / "test.jsonl").read_text().strip())
    assert train["label"] == "negative"
    assert test_row["label"] == "positive"
    assert Path(train["image"]).is_file()
    assert Path(test_row["image"]).is_file()
    assert result["summary"]["source_fingerprint"] == expected
    image_artifact = next(item for item in result["artifacts"] if item["kind"] == "dataset_source_images")
    assert image_artifact["record_count"] == 2
    assert len(image_artifact["checksum"]) == 64
    manifest = json.loads((output / "dataset_manifest.json").read_text())
    assert manifest["materialized_image_count"] == 2
    assert manifest["materialized_images_checksum"] == image_artifact["checksum"]
