import hashlib
import json
import random
from collections import defaultdict
from pathlib import Path
from typing import Any

from pipeline_core.handlers.datasets import (
    _image_records,
    _normalize_split,
    _read_manifest,
    _fingerprint,
)

SPLITS = ("train", "validation", "test")


def _records(config: dict[str, Any]) -> tuple[list[dict[str, str]], str]:
    source_type = config.get("source_type")
    source_uri = Path(str(config.get("source_uri") or "")).expanduser().resolve()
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
    records, source_fingerprint = _records(config)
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

    output_dir = Path(str(config.get("output_dir") or "")).expanduser().resolve()
    if not str(config.get("output_dir") or "").strip():
        raise ValueError("An output directory is required.")
    output_dir.mkdir(parents=True, exist_ok=True)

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
