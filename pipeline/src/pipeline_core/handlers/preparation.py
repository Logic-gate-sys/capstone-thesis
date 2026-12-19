import hashlib
import json
import random
from collections import defaultdict
from pathlib import Path
from typing import Any

from datasets import load_dataset
from PIL import Image

from pipeline_core.handlers.datasets import (
    _image_records,
    _normalize_split,
    _read_manifest,
    _fingerprint,
)

SPLITS = ("train", "validation", "test")


def _records(config: dict[str, Any], output_dir: Path) -> tuple[list[dict[str, str]], str]:
    source_type = config.get("source_type")
    source_uri_value = str(config.get("source_uri") or "").strip()
    source_uri = Path(source_uri_value).expanduser().resolve()
    source_config = config.get("dataset_config") or {}

    if source_type == "local_folder":
        if not source_uri.is_dir():
            raise ValueError(f"Image folder does not exist: {source_uri}")
        source_records = _image_records(source_uri)
        return (
            [
                {"image": str(path.resolve()), "label": label, "split": split}
                for path, label, split in source_records
            ],
            _fingerprint(source_records, source_uri),
        )

    if source_type == "huggingface":
        source_config = config.get("dataset_config") or {}
        revision = str(config.get("source_revision") or "").strip()
        if not revision:
            raise ValueError("Hugging Face dataset preparation requires a pinned source revision.")
        options: dict[str, Any] = {
            "revision": revision,
            "name": source_config.get("subset") or None,
        }
        cache_dir = str(source_config.get("cache_dir") or "").strip()
        if cache_dir:
            options["cache_dir"] = cache_dir
        loaded = load_dataset(source_uri_value, **options)
        splits = loaded if isinstance(loaded, dict) else {"train": loaded}
        if not splits:
            raise ValueError("Hugging Face dataset has no splits.")
        first_split = next(iter(splits.values()))
        features = first_split.features
        image_column = str(source_config.get("image_column") or "").strip()
        label_column = str(source_config.get("label_column") or "").strip()
        if not image_column or image_column not in features:
            image_column = next(
                (name for name, feature in features.items() if name in {"image", "img"} or feature.__class__.__name__ == "Image"),
                "",
            )
        if not label_column or label_column not in features:
            label_column = next(
                (name for name in ("label", "labels") if name in features),
                "",
            )
        if not image_column or not label_column:
            raise ValueError("Could not resolve Hugging Face image and label columns; configure them explicitly.")
        label_feature = features[label_column]
        image_dir = output_dir / "source_images"
        image_dir.mkdir(parents=True, exist_ok=True)
        output: list[dict[str, str]] = []
        for split_name, split_dataset in sorted(splits.items()):
            normalized_split = _normalize_split(str(split_name))
            for index, row in enumerate(split_dataset):
                image_value = row.get(image_column)
                if image_value is None:
                    raise ValueError(f"Hugging Face record {split_name}[{index}] has no image.")
                if isinstance(image_value, Image.Image):
                    image = image_value
                elif isinstance(image_value, dict) and image_value.get("path"):
                    image = Image.open(image_value["path"])
                elif isinstance(image_value, dict) and image_value.get("bytes"):
                    import io
                    image = Image.open(io.BytesIO(image_value["bytes"]))
                else:
                    raise ValueError(f"Hugging Face record {split_name}[{index}] has an unsupported image value.")
                target = image_dir / f"{normalized_split}-{index:08d}.png"
                try:
                    image.convert("RGB").save(target, format="PNG")
                finally:
                    image.close()
                label_value = row.get(label_column)
                if hasattr(label_feature, "int2str"):
                    label_value = label_feature.int2str(label_value)
                if label_value is None or not str(label_value).strip():
                    raise ValueError(f"Hugging Face record {split_name}[{index}] has no label.")
                output.append({
                    "image": str(target.resolve()),
                    "label": str(label_value).strip(),
                    "split": normalized_split,
                })
        fingerprint = hashlib.sha256(
            f"{source_uri_value}\0{revision}\0{source_config.get('subset', '')}".encode()
        ).hexdigest()
        return output, fingerprint

    if source_type == "manifest":
        if not source_uri.is_file():
            raise ValueError(f"Dataset manifest does not exist: {source_uri}")
        rows = _read_manifest(source_uri)
        image_column = str(source_config.get("image_column") or "image")
        label_column = str(source_config.get("label_column") or "label")
        split_column = str(source_config.get("split_column") or "")
        if not rows:
            raise ValueError("Dataset manifest contains no rows.")
        missing = [
            name for name in (image_column, label_column, split_column)
            if name and name not in rows[0]
        ]
        if missing:
            raise ValueError(f"Manifest is missing columns: {', '.join(missing)}.")
        output = []
        source_records = []
        for index, row in enumerate(rows, start=2):
            image_value = row.get(image_column)
            label_value = row.get(label_column)
            if not isinstance(image_value, str) or not image_value.strip():
                raise ValueError(f"Manifest row {index} has no image path.")
            if label_value is None or not str(label_value).strip():
                raise ValueError(f"Manifest row {index} has no label.")
            image_path = Path(image_value).expanduser()
            if not image_path.is_absolute():
                image_path = source_uri.parent / image_path
            image_path = image_path.resolve()
            if not image_path.is_file():
                raise ValueError(f"Manifest image does not exist: {image_path}")
            split_value = row.get(split_column) if split_column else ""
            normalized_split = _normalize_split(str(split_value)) if split_value else ""
            normalized_label = str(label_value).strip()
            output.append({
                "image": str(image_path),
                "label": normalized_label,
                "split": normalized_split,
            })
            source_records.append((image_path, normalized_label, normalized_split))
        return output, _fingerprint(source_records, source_uri.parent)

    raise ValueError(
        "Dataset preparation currently supports local image folders and manifests; "
        "Hugging Face dataset materialization is not available yet."
    )


def _stratified_split(
    records: list[dict[str, str]],
    ratios: dict[str, float],
    seed: int,
) -> dict[str, list[dict[str, str]]]:
    rng = random.Random(seed)
    grouped: dict[str, list[dict[str, str]]] = defaultdict(list)
    for record in records:
        grouped[record["label"]].append(record)

    output = {split: [] for split in SPLITS}
    for label in sorted(grouped):
        group = grouped[label]
        rng.shuffle(group)
        exact = [len(group) * ratios[split] for split in SPLITS]
        counts = [int(value) for value in exact]
        remainder = len(group) - sum(counts)
        order = sorted(range(len(SPLITS)), key=lambda index: exact[index] - counts[index], reverse=True)
        for index in order[:remainder]:
            counts[index] += 1

        offset = 0
        for split, count in zip(SPLITS, counts, strict=True):
            output[split].extend(group[offset:offset + count])
            offset += count

    for split in SPLITS:
        rng.shuffle(output[split])
    return output


def _checksum(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as file:
        for chunk in iter(lambda: file.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def prepare_dataset(config: dict[str, Any]) -> dict[str, Any]:
    output_dir_value = str(config.get("output_dir") or "").strip()
    if not output_dir_value:
        raise ValueError("An output directory is required.")
    output_dir = Path(output_dir_value).expanduser().resolve()
    output_dir.mkdir(parents=True, exist_ok=True)
    records, source_fingerprint = _records(config, output_dir)
    expected_fingerprint = str(config.get("expected_fingerprint") or "")
    if expected_fingerprint and source_fingerprint != expected_fingerprint:
        raise ValueError(
            "Dataset source changed after validation. Refresh and validate a new dataset version before preparing it."
        )
    if not records:
        raise ValueError("Dataset contains no image records.")

    policy = str(config.get("split_policy") or "native")
    if policy == "native":
        if any(not record["split"] for record in records):
            raise ValueError("Native split policy selected, but one or more records have no split.")
        unknown = sorted({record["split"] for record in records} - set(SPLITS))
        if unknown:
            raise ValueError(f"Unsupported native split name(s): {', '.join(unknown)}.")
        split_records = {split: [] for split in SPLITS}
        for record in records:
            split_records[record["split"]].append(record)
    elif policy == "stratified":
        ratios = {
            "train": float(config.get("train_ratio", 0.7)),
            "validation": float(config.get("validation_ratio", 0.15)),
            "test": float(config.get("test_ratio", 0.15)),
        }
        if any(value < 0 for value in ratios.values()) or abs(sum(ratios.values()) - 1.0) > 0.0001:
            raise ValueError("Split ratios must be non-negative and sum to 1.")
        split_records = _stratified_split(records, ratios, int(config.get("seed", 42)))
    else:
        raise ValueError(f"Unsupported split policy '{policy}'.")

    label_mapping = config.get("label_mapping") or {}
    labels = sorted({record["label"] for record in records})
    missing = [label for label in labels if not str(label_mapping.get(label, "")).strip()]
    if missing:
        raise ValueError(f"Missing label mapping for: {', '.join(missing)}.")

    artifacts = []
    split_counts = {}
    for split in SPLITS:
        path = output_dir / f"{split}.jsonl"
        temporary = path.with_suffix(".jsonl.tmp")
        count = 0
        with temporary.open("w", encoding="utf-8") as file:
            for record in split_records[split]:
                row = {
                    "image": record["image"],
                    "label": str(label_mapping[record["label"]]).strip(),
                    "source_label": record["label"],
                }
                file.write(json.dumps(row, ensure_ascii=False) + "\n")
                count += 1
        temporary.replace(path)
        split_counts[split] = count
        artifacts.append({
            "kind": f"dataset_split_{split}",
            "path": str(path),
            "checksum": _checksum(path),
            "record_count": count,
        })

    resize_width = int(config.get("resize_width", 224))
    resize_height = int(config.get("resize_height", 224))
    if not 16 <= resize_width <= 4096 or not 16 <= resize_height <= 4096:
        raise ValueError("Preprocessing dimensions must be between 16 and 4096 pixels.")

    materialized_image_count = 0
    materialized_images_checksum = ""
    if config.get("source_type") == "huggingface":
        image_files = sorted((output_dir / "source_images").glob("*.png"))
        image_digest = hashlib.sha256()
        materialized_image_count = len(image_files)
        for image_path in image_files:
            image_digest.update(image_path.name.encode("utf-8"))
            image_digest.update(_checksum(image_path).encode("ascii"))
        materialized_images_checksum = image_digest.hexdigest()
        artifacts.append({
            "kind": "dataset_source_images",
            "path": str((output_dir / "source_images").resolve()),
            "checksum": materialized_images_checksum,
            "record_count": materialized_image_count,
        })

    summary = {
        "experiment_id": str(config.get("experiment_id") or ""),
        "dataset_version_id": str(config.get("dataset_version_id") or ""),
        "source_revision": str(config.get("source_revision") or ""),
        "split_policy": policy,
        "preprocessing": {
            "resize_width": resize_width,
            "resize_height": resize_height,
            "normalize_images": bool(config.get("normalize_images", True)),
            "note": "Settings are recorded for the model processor; source images are not modified.",
        },
        "seed": int(config.get("seed", 42)) if policy == "stratified" else None,
        "record_count": len(records),
        "source_fingerprint": source_fingerprint,
        "materialized_image_count": materialized_image_count,
        "materialized_images_checksum": materialized_images_checksum,
        "split_counts": split_counts,
        "labels": labels,
        "label_mapping": {label: str(label_mapping[label]).strip() for label in labels},
    }
    summary_path = output_dir / "dataset_manifest.json"
    temporary_summary = output_dir / "dataset_manifest.json.tmp"
    temporary_summary.write_text(json.dumps(summary, indent=2) + "\n", encoding="utf-8")
    temporary_summary.replace(summary_path)
    artifacts.append({
        "kind": "dataset_manifest",
        "path": str(summary_path),
        "checksum": _checksum(summary_path),
        "record_count": len(records),
    })
    return {"summary": summary, "artifacts": artifacts}


def handle_prepare_dataset(job_id: str, config: dict[str, Any], emit_fn) -> None:
    emit_fn("progress", job_id, phase="preparing_dataset", progress=0.05,
            message="Reading dataset records and validating split configuration.")
    result = prepare_dataset(config)
    for artifact in result["artifacts"]:
        emit_fn("artifact", job_id, **artifact)
    emit_fn("complete", job_id, status="success", metadata=result["summary"],
            message=f"Prepared {result['summary']['record_count']:,} records.")
