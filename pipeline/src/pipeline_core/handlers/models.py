import hashlib
import io
import os
import shutil
import threading
import time
from collections.abc import Callable
from pathlib import Path
from threading import Event
from typing import Any

_HUB_TIMEOUT_SECONDS = 5
os.environ.setdefault("HF_HUB_DOWNLOAD_TIMEOUT", str(_HUB_TIMEOUT_SECONDS))

from huggingface_hub import HfApi, snapshot_download
from huggingface_hub.utils import tqdm as hub_tqdm


class DownloadCancelled(Exception):
    pass


def _compute_dir_checksum(
    directory: Path,
    progress_fn: Callable[[int, int], None] | None = None,
) -> str:
    """Computes a deterministic SHA-256 digest over sorted relative file paths and sizes/hashes."""
    hasher = hashlib.sha256()
    files = sorted([p for p in directory.rglob("*") if p.is_file()])
    total_bytes = sum(path.stat().st_size for path in files)
    processed_bytes = 0
    if progress_fn:
        progress_fn(processed_bytes, total_bytes)

    for file_path in files:
        rel_path = file_path.relative_to(directory).as_posix()
        hasher.update(rel_path.encode("utf-8"))
        with open(file_path, "rb") as f:
            while chunk := f.read(1024 * 1024):
                hasher.update(chunk)
                processed_bytes += len(chunk)
                if progress_fn:
                    progress_fn(processed_bytes, total_bytes)

    if progress_fn:
        progress_fn(processed_bytes, total_bytes)
    return hasher.hexdigest()


class _DownloadProgress:
    def __init__(
        self,
        job_id: str,
        emit_fn: Callable[..., None],
        total_bytes: int | None,
        cancel_event: Event | None = None,
    ) -> None:
        self.job_id = job_id
        self.emit_fn = emit_fn
        self.total_bytes = total_bytes
        self.cancel_event = cancel_event
        self._lock = threading.Lock()
        self._last_emit = 0.0
        self._last_percent: dict[str, float] = {}

    def report(
        self,
        phase: str,
        completed_bytes: int,
        total_bytes: int | None = None,
        *,
        force: bool = False,
        message: str | None = None,
    ) -> None:
        if self.cancel_event and self.cancel_event.is_set():
            raise DownloadCancelled("Download cancelled by user.")

        total = self.total_bytes if total_bytes is None else total_bytes
        completed = max(0, completed_bytes)
        percent = min(100, round(completed / total * 100, 1)) if total else None
        now = time.monotonic()

        with self._lock:
            last_percent = self._last_percent.get(phase, -1)
            percent_changed = percent is not None and percent >= last_percent + 1
            heartbeat_due = now - self._last_emit >= 1
            if not (force or percent_changed or heartbeat_due):
                return

            self._last_emit = now
            if percent is not None:
                self._last_percent[phase] = percent

        if message is None:
            message = (
                f"{phase.capitalize()}: {completed:,} / {total:,} bytes"
                if total
                else f"{phase.capitalize()}: {completed:,} bytes"
            )
        self.emit_fn(
            "progress",
            self.job_id,
            phase=phase,
            percent=percent,
            bytes_completed=completed,
            bytes_total=total,
            message=message,
        )


def _model_total_bytes(repo_id: str, revision: str | None, token: str | None) -> int | None:
    info = HfApi(token=token).model_info(
        repo_id,
        revision=revision,
        files_metadata=True,
        timeout=_HUB_TIMEOUT_SECONDS,
    )
    sizes = [getattr(file, "size", None) for file in info.siblings]
    if not sizes or any(not isinstance(size, int) or size < 0 for size in sizes):
        return None
    return sum(sizes)


def _progress_tqdm_class(progress: _DownloadProgress) -> type:
    class DownloadProgressTqdm(hub_tqdm):
        def __init__(self, *args: Any, **kwargs: Any) -> None:
            desc = str(kwargs.get("desc", ""))
            self._reports_download = (
                kwargs.get("unit") == "B" and desc.startswith("Reconstructing")
            )
            kwargs["file"] = io.StringIO()
            kwargs["disable"] = False
            super().__init__(*args, **kwargs)

        def update(self, n: int | float = 1) -> bool | None:
            result = super().update(n)
            if self._reports_download:
                progress.report("download", int(self.n))
            return result

    return DownloadProgressTqdm


def handle_search(job_id: str, config: dict[str, Any], emit_fn: Callable[..., None]) -> None:
    """Searches Hugging Face Hub models by query, architecture/task tags, and library."""
    query: str | None = config.get("query")
    pipeline_tag: str | None = config.get("pipeline_tag")
    library: str | None = config.get("library")
    limit: int = int(config.get("limit", 20))

    emit_fn(
        event_type="progress",
        job_id=job_id,
        progress=0.1,
        message=f"Querying Hugging Face Hub (query={query!r}, tag={pipeline_tag!r})...",
    )

    api = HfApi()
    models = api.list_models(
        search=query,
        filter=pipeline_tag,
        sort="downloads",
        limit=limit,
        full=False,
    )
    results: list[dict[str, Any]] = [
        {
            "repo_id": m.id,
            "author": getattr(m, "author", None),
            "family": getattr(m,"family", None),
            "revision": getattr(m, "revision", None),
            "downloads": getattr(m, "downloads", 0) or 0,
            "likes": getattr(m, "likes", 0) or 0,
            "size": getattr(m, "size", 0) or 0,
            "pipeline_tag": getattr(m, "pipeline_tag", None),
            "tags": getattr(m, "tags", []) or [],
            "library_name": getattr(m, "library_name", "") or library,
            "last_modified": str(m.last_modified)
            if getattr(m, "last_modified", None)
            else None,
        }
        for m in models
    ]

    emit_fn(
        "progress",
        job_id,
        progress=0.9,
        message=f"Retrieved {len(results)} candidate models.",
    )
    emit_fn(event_type="search_results", job_id=job_id, models=results)
    emit_fn(
        "complete",
        job_id,
        status="success",
        message=f"Search finished with {len(results)} results.",
    )


def handle_download(
    job_id: str,
    config: dict[str, Any],
    emit_fn: Callable[..., None],
    cancel_event: Event | None = None,
) -> None:
    """Downloads a Hugging Face model snapshot and records provenance metadata."""
    repo_id: str | None = config.get("repo_id")
    revision: str | None = config.get("revision")
    model_id: str | None = config.get("model_id")
    save_dir: str = config.get("save_dir", "artifacts/models")
    token: str | None = config.get("hf_token")

    if not repo_id or not isinstance(repo_id, str):
        emit_fn(
            "error", job_id, message="Missing or invalid 'repo_id' in download config."
        )
        return

    model_dir = model_id or repo_id.replace("/", "__")
    if Path(model_dir).name != model_dir or model_dir in {".", ".."}:
        emit_fn("error", job_id, message="Invalid model ID in download config.")
        return

    target_dir = Path(save_dir) / model_dir
    target_dir.mkdir(parents=True, exist_ok=True)

    progress = _DownloadProgress(job_id, emit_fn, None, cancel_event)
    try:
        progress.report(
            "resolving",
            0,
            force=True,
            message=f"Checking file sizes for '{repo_id}'...",
        )
        try:
            total_bytes = _model_total_bytes(repo_id, revision, token)
        except Exception:
            total_bytes = None

        progress.total_bytes = total_bytes
        progress.report(
            "download",
            0,
            force=True,
            message=(
                f"Downloading '{repo_id}'..."
                if total_bytes is not None
                else f"Downloading '{repo_id}'; total size unavailable, reporting bytes received."
            ),
        )

        downloaded_path = snapshot_download(
            repo_id=repo_id,
            revision=revision,
            local_dir=str(target_dir),
            token=token,
            etag_timeout=_HUB_TIMEOUT_SECONDS,
            tqdm_class=_progress_tqdm_class(progress),
        )

        progress.report(
            "checksum",
            0,
            0,
            force=True,
            message="Verifying downloaded files...",
        )
        checksum = _compute_dir_checksum(
            Path(downloaded_path),
            progress_fn=lambda completed, total: progress.report(
                "checksum",
                completed,
                total,
                force=completed == total,
            ),
        )

        emit_fn(
            "artifact",
            job_id,
            artifact_type="model_checkpoint",
            repo_id=repo_id,
            revision=revision or "main",
            path=downloaded_path,
            checksum=checksum,
        )
        emit_fn(
            "complete",
            job_id,
            status="success",
            message=f"Model '{repo_id}' downloaded and verified.",
            path=downloaded_path,
            checksum=checksum,
        )
    except DownloadCancelled:
        shutil.rmtree(target_dir)
        raise
