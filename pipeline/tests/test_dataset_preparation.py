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
