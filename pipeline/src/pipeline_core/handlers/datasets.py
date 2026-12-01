import csv
import hashlib
import json
from collections import Counter
from collections.abc import Callable
from pathlib import Path
from typing import Any

from datasets import Image as ImageFeature
from datasets import load_dataset
from huggingface_hub import HfApi
from PIL import Image

IMAGE_SUFFIXES = {".bmp", ".jpeg", ".jpg", ".png", ".tif", ".tiff", ".webp"}
SPLIT_NAMES = {"train", "validation", "valid", "val", "test"}


def _normalize_split(value: str) -> str:
    value = value.strip().lower()
    return "validation" if value in {"valid", "val"} else value


def _image_records(root: Path) -> list[tuple[Path, str, str]]:
    directories = sorted(path for path in root.iterdir() if path.is_dir())
    split_directories = [
        path for path in directories if path.name.lower() in SPLIT_NAMES
    ]
    records: list[tuple[Path, str, str]] = []

    if split_directories:
        for split_dir in split_directories:
            split = _normalize_split(split_dir.name)
            for label_dir in sorted(path for path in split_dir.iterdir() if path.is_dir()):
                records.extend(
                    (path, label_dir.name, split)
                    for path in sorted(label_dir.rglob("*"))
                    if path.is_file() and path.suffix.lower() in IMAGE_SUFFIXES
                )
        return records

    for label_dir in directories:
        records.extend(
            (path, label_dir.name, "")
            for path in sorted(label_dir.rglob("*"))
            if path.is_file() and path.suffix.lower() in IMAGE_SUFFIXES
        )
    return records


def _validate_images(records: list[tuple[Path, str, str]]) -> None:
    if not records:
        raise ValueError(
            "No images found. Use class subfolders or choose a CSV/JSON manifest."
        )

    for path, _, _ in records:
        try:
            with Image.open(path) as image:
                image.verify()
        except Exception as error:
            raise ValueError(f"Cannot read image '{path}': {error}") from error


def _fingerprint(records: list[tuple[Path, str, str]], root: Path) -> str:
    digest = hashlib.sha256()
    for path, label, split in records:
        stat = path.stat()
        try:
            relative_path = path.relative_to(root).as_posix()
        except ValueError:
            relative_path = path.as_posix()
        digest.update(
            f"{relative_path}\0{stat.st_size}\0{stat.st_mtime_ns}\0{label}\0{split}\n".encode()
        )
    return digest.hexdigest()


def _summarize_records(
    records: list[tuple[Path, str, str]],
    root: Path,
    image_column: str,
    label_column: str,
    split_column: str,
) -> dict[str, Any]:
    label_counts = Counter(label for _, label, _ in records)
    split_counts = Counter(split for _, _, split in records if split)
    return {
        "record_count": len(records),
        "labels": [
            {"name": name, "count": count}
            for name, count in sorted(label_counts.items())
        ],
        "splits": [
            {"name": name, "count": count}
            for name, count in sorted(split_counts.items())
        ],
        "image_column": image_column,
        "label_column": label_column,
        "split_column": split_column,
        "cache_path": "",
        "fingerprint": _fingerprint(records, root),
    }


def _inspect_folder(source_uri: str) -> dict[str, Any]:
    root = Path(source_uri).expanduser().resolve()
    if not root.is_dir():
        raise ValueError(f"Image folder does not exist: {root}")
    records = _image_records(root)
    _validate_images(records)
    return _summarize_records(records, root, "image", "label", "split")


def _read_manifest(path: Path) -> list[dict[str, Any]]:
    suffix = path.suffix.lower()
    if suffix == ".csv":
        with path.open(newline="", encoding="utf-8-sig") as file:
            return list(csv.DictReader(file))
    if suffix in {".jsonl", ".ndjson"}:
        with path.open(encoding="utf-8") as file:
            rows = [json.loads(line) for line in file if line.strip()]
        if all(isinstance(row, dict) for row in rows):
            return rows
        raise ValueError("Manifest rows must be JSON objects.")
    if suffix == ".json":
        with path.open(encoding="utf-8") as file:
            data = json.load(file)
        if isinstance(data, dict):
            data = data.get("data")
        if isinstance(data, list) and all(isinstance(row, dict) for row in data):
            return data
    raise ValueError("Manifest must be a CSV, JSON array, or JSON Lines file.")


def _inspect_manifest(
    source_uri: str,
    config: dict[str, Any],
) -> dict[str, Any]:
    manifest = Path(source_uri).expanduser().resolve()
    if not manifest.is_file():
        raise ValueError(f"Dataset manifest does not exist: {manifest}")

    image_column = str(config.get("image_column") or "image")
    label_column = str(config.get("label_column") or "label")
    split_column = str(config.get("split_column") or "")
    rows = _read_manifest(manifest)
    if not rows:
        raise ValueError("Dataset manifest contains no rows.")
    missing_columns = [
        column
        for column in (image_column, label_column, split_column)
        if column and column not in rows[0]
    ]
    if missing_columns:
        raise ValueError(f"Manifest is missing columns: {', '.join(missing_columns)}.")

    records: list[tuple[Path, str, str]] = []
    root = manifest.parent
    for row_number, row in enumerate(rows, start=2):
        image_value = row.get(image_column)
        label_value = row.get(label_column)
        if not isinstance(image_value, str) or not image_value.strip():
            raise ValueError(f"Manifest row {row_number} has no image path.")
        if label_value is None or not str(label_value).strip():
            raise ValueError(f"Manifest row {row_number} has no label.")
        image_path = Path(image_value).expanduser()
        if not image_path.is_absolute():
            image_path = root / image_path
        split_value = row.get(split_column) if split_column else ""
        records.append(
            (
                image_path.resolve(),
                str(label_value).strip(),
                _normalize_split(str(split_value)) if split_value else "",
            )
        )

    missing_images = [str(path) for path, _, _ in records if not path.is_file()]
    if missing_images:
        raise ValueError(f"Manifest references missing image: {missing_images[0]}")
    _validate_images(records)
    return _summarize_records(
        records,
        root,
        image_column,
        label_column,
        split_column,
    )


def _find_column(
    configured_column: str,
    features: dict[str, Any],
    candidates: list[str],
    predicate: Callable[[Any], bool],
    description: str,
) -> str:
    if configured_column:
        if configured_column not in features:
            raise ValueError(f"Dataset has no {description} column '{configured_column}'.")
        if not predicate(features[configured_column]):
            raise ValueError(f"Column '{configured_column}' is not a valid {description} column.")
        return configured_column

    for column, feature in features.items():
        if column in candidates and predicate(feature):
            return column
    for column, feature in features.items():
        if predicate(feature):
            return column
    raise ValueError(f"Could not identify an {description} column; choose one explicitly.")


def _find_label_column(configured_column: str, features: dict[str, Any]) -> str:
    if configured_column:
        if configured_column not in features or isinstance(features[configured_column], ImageFeature):
            raise ValueError(f"Dataset has no valid label column '{configured_column}'.")
        return configured_column

    for column in ("label", "labels"):
        if column in features and not isinstance(features[column], ImageFeature):
            return column
    for column, feature in features.items():
        if hasattr(feature, "names") and not isinstance(feature, ImageFeature):
            return column
    raise ValueError("Could not identify a label column; choose one explicitly.")


def _inspect_hub_dataset(
    source_uri: str,
    revision: str,
    config: dict[str, Any],
    cache_dir: str,
) -> tuple[dict[str, Any], str]:
    info = HfApi().dataset_info(source_uri, revision=revision, timeout=5)
    pinned_revision = info.sha
    if not pinned_revision:
        raise ValueError("Hugging Face did not return a pinned dataset revision.")

    dataset = load_dataset(
        source_uri,
        name=config.get("subset") or None,
        revision=pinned_revision,
        cache_dir=cache_dir,
    )
    splits = dataset if isinstance(dataset, dict) else {"train": dataset}
    if not splits:
        raise ValueError("Hugging Face dataset has no splits.")

    features = next(iter(splits.values())).features
    image_column = _find_column(
        str(config.get("image_column") or ""),
        features,
        [],
        lambda feature: isinstance(feature, ImageFeature),
        "image",
    )
    label_column = _find_label_column(
        str(config.get("label_column") or ""),
        features,
    )
    label_feature = features[label_column]

    label_counts: Counter[str] = Counter()
    split_counts: list[dict[str, Any]] = []
    record_count = 0
    for split_name, split_dataset in sorted(splits.items()):
        count = len(split_dataset)
        record_count += count
        split_counts.append({"name": str(split_name), "count": count})
        labels = Counter(split_dataset[label_column])
        for value, label_count in labels.items():
            label = label_feature.int2str(value) if hasattr(label_feature, "int2str") else str(value)
            label_counts[label] += label_count

    fingerprint = hashlib.sha256(
        f"{source_uri}\0{pinned_revision}\0{config.get('subset', '')}".encode()
    ).hexdigest()
    return (
        {
            "record_count": record_count,
            "labels": [
                {"name": name, "count": count}
                for name, count in sorted(label_counts.items())
            ],
            "splits": split_counts,
            "image_column": image_column,
            "label_column": label_column,
            "split_column": "",
            "cache_path": str(Path(cache_dir).resolve()),
            "fingerprint": fingerprint,
        },
        pinned_revision,
    )


def inspect_dataset(config: dict[str, Any]) -> tuple[dict[str, Any], str]:
    source_type = config.get("source_type")
    source_uri = str(config.get("source_uri") or "").strip()
    source_config = config.get("config") or {}
    if not source_uri:
        raise ValueError("Dataset source is required.")

    if source_type == "local_folder":
        return _inspect_folder(source_uri), "local"
    if source_type == "manifest":
        return _inspect_manifest(source_uri, source_config), "local"
    if source_type == "huggingface":
        return _inspect_hub_dataset(
            source_uri,
            str(config.get("revision") or "main"),
            source_config,
            str(config.get("cache_dir") or ""),
        )
    raise ValueError(f"Unsupported dataset source type '{source_type}'.")


def handle_inspect_dataset(
    job_id: str,
    config: dict[str, Any],
    emit_fn,
) -> None:
    emit_fn(
        "progress",
        job_id,
        phase="validation",
        progress=0.1,
        message="Inspecting dataset source and labels...",
    )
    metadata, revision = inspect_dataset(config)
    emit_fn(
        "complete",
        job_id,
        status="success",
        source_revision=revision,
        metadata=metadata,
        message=f"Validated {metadata['record_count']:,} dataset records.",
    )
