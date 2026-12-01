import csv
from pathlib import Path
from types import SimpleNamespace

import pytest
from datasets import Image as ImageFeature
from PIL import Image

from pipeline_core.handlers import datasets


def _write_image(path: Path):
    path.parent.mkdir(parents=True, exist_ok=True)
    Image.new("RGB", (8, 8), color="white").save(path)


def test_inspects_class_folders_and_native_splits(tmp_path):
    _write_image(tmp_path / "train" / "healthy" / "one.png")
    _write_image(tmp_path / "train" / "infected" / "two.png")
    _write_image(tmp_path / "test" / "infected" / "three.png")

    metadata, revision = datasets.inspect_dataset({
        "source_type": "local_folder",
        "source_uri": str(tmp_path),
    })

    assert revision == "local"
    assert metadata["record_count"] == 3
    assert metadata["labels"] == [
        {"name": "healthy", "count": 1},
        {"name": "infected", "count": 2},
    ]
    assert metadata["splits"] == [
        {"name": "test", "count": 1},
        {"name": "train", "count": 2},
    ]
    assert metadata["fingerprint"]


def test_inspects_csv_manifest_with_relative_paths(tmp_path):
    _write_image(tmp_path / "images" / "case.png")
    manifest = tmp_path / "data.csv"
    with manifest.open("w", newline="", encoding="utf-8") as file:
        writer = csv.DictWriter(file, fieldnames=["file", "diagnosis", "partition"])
        writer.writeheader()
        writer.writerow({
            "file": "images/case.png",
            "diagnosis": "infection",
            "partition": "val",
        })

    metadata, _ = datasets.inspect_dataset({
        "source_type": "manifest",
        "source_uri": str(manifest),
        "config": {
            "image_column": "file",
            "label_column": "diagnosis",
            "split_column": "partition",
        },
    })

    assert metadata["record_count"] == 1
    assert metadata["labels"] == [{"name": "infection", "count": 1}]
    assert metadata["splits"] == [{"name": "validation", "count": 1}]


def test_manifest_can_reference_images_outside_its_directory(tmp_path):
    source_dir = tmp_path / "source"
    manifest_dir = tmp_path / "manifests"
    image_path = source_dir / "case.png"
    manifest = manifest_dir / "data.csv"
    _write_image(image_path)
    manifest_dir.mkdir()
    with manifest.open("w", newline="", encoding="utf-8") as file:
        writer = csv.DictWriter(file, fieldnames=["image", "label"])
        writer.writeheader()
        writer.writerow({"image": str(image_path), "label": "healthy"})

    metadata, _ = datasets.inspect_dataset({
        "source_type": "manifest",
        "source_uri": str(manifest),
    })

    assert metadata["record_count"] == 1
    assert metadata["fingerprint"]


def test_pins_and_caches_hugging_face_dataset(monkeypatch, tmp_path):
    class FakeLabelFeature:
        names = ["healthy", "infected"]

        def int2str(self, value):
            return self.names[value]

    class FakeSplit:
        features = {"image": ImageFeature(), "target": FakeLabelFeature()}

        def __init__(self, labels):
            self.labels = labels

        def __len__(self):
            return len(self.labels)

        def __getitem__(self, column):
            assert column == "target"
            return self.labels

    class FakeHub:
        def dataset_info(self, repo_id, revision, timeout):
            assert repo_id == "owner/dataset"
            assert revision == "main"
            assert timeout == 5
            return SimpleNamespace(sha="commit-123")

    def fake_load_dataset(repo_id, name, revision, cache_dir):
        assert repo_id == "owner/dataset"
        assert revision == "commit-123"
        assert cache_dir == str(tmp_path / "cache")
        return {
            "train": FakeSplit([0, 1, 1]),
            "test": FakeSplit([0]),
        }

    monkeypatch.setattr(datasets, "HfApi", FakeHub)
    monkeypatch.setattr(datasets, "load_dataset", fake_load_dataset)
    metadata, revision = datasets.inspect_dataset({
        "source_type": "huggingface",
        "source_uri": "owner/dataset",
        "revision": "main",
        "cache_dir": str(tmp_path / "cache"),
        "config": {"image_column": "image", "subset": "default"},
    })

    assert revision == "commit-123"
    assert metadata["record_count"] == 4
    assert metadata["labels"] == [
        {"name": "healthy", "count": 2},
        {"name": "infected", "count": 2},
    ]
    assert metadata["cache_path"] == str((tmp_path / "cache").resolve())


def test_manifest_reports_missing_columns(tmp_path):
    manifest = tmp_path / "data.csv"
    manifest.write_text("file,category\nimage.png,healthy\n", encoding="utf-8")

    with pytest.raises(ValueError, match="missing columns: image, label"):
        datasets.inspect_dataset({
            "source_type": "manifest",
            "source_uri": str(manifest),
        })
