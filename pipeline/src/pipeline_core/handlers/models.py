import hashlib
import io
import os
import shutil
import time
from collections.abc import Callable
from pathlib import Path
from threading import Event, Lock
from typing import Any

_HUB_TIMEOUT_SECONDS = 5
os.environ.setdefault("HF_HUB_DOWNLOAD_TIMEOUT", str(_HUB_TIMEOUT_SECONDS))

from huggingface_hub import HfApi, snapshot_download
from huggingface_hub.utils import tqdm as hub_tqdm


# Custom error for cancelled downloads
class DownloadCancelled(Exception):
    pass


def _compute_dir_checksum(
    directory: Path,
    progress_fn: Callable[[int, int], None] | None = None,
) -> str:
    """Hash sorted relative paths and file contents, reporting byte progress."""
    hasher = hashlib.sha256()
    files = sorted(path for path in directory.rglob("*") if path.is_file())
    total_bytes = sum(path.stat().st_size for path in files)
    processed_bytes = 0
    if progress_fn is not None:
        progress_fn(processed_bytes, total_bytes)

    for file_path in files:
        rel_path = file_path.relative_to(directory).as_posix()
        hasher.update(rel_path.encode("utf-8"))
        with file_path.open("rb") as file:
            while chunk := file.read(1024 * 1024):
                hasher.update(chunk)
                processed_bytes += len(chunk)
                if progress_fn is not None:
                    progress_fn(processed_bytes, total_bytes)

    if progress_fn is not None:
        progress_fn(processed_bytes, total_bytes)
    return hasher.hexdigest()


ProgressReporter = Callable[..., None]


def _create_progress_reporter(
    job_id: str,
    emit_fn: Callable[..., None],
    cancel_event: Event | None,
) -> tuple[ProgressReporter, Callable[[int | None], None]]:
    total_bytes: int | None = None
    last_emit = 0.0
    last_percent: dict[str, float] = {}
    lock = Lock()

    def set_total_bytes(value: int | None) -> None:
        nonlocal total_bytes
        total_bytes = value

    def report_progress(
        phase: str,
        completed_bytes: int,
        phase_total_bytes: int | None = None,
        *,
        force: bool = False,
        message: str | None = None,
    ) -> None:
        nonlocal last_emit
        if cancel_event is not None and cancel_event.is_set():
            raise DownloadCancelled("Download cancelled by user.")

        total = total_bytes if phase_total_bytes is None else phase_total_bytes
        completed = max(0, completed_bytes)
        percent = min(100, round(completed / total * 100, 1)) if total else None
        now = time.monotonic()

        with lock:
            last_phase_percent = last_percent.get(phase, -1)
            percent_changed = percent is not None and percent >= last_phase_percent + 1
            heartbeat_due = now - last_emit >= 1
            if not (force or percent_changed or heartbeat_due):
                return

            last_emit = now
            if percent is not None:
                last_percent[phase] = percent

        if message is None:
            message = (
                f"{phase.capitalize()}: {completed:,} / {total:,} bytes"
                if total
                else f"{phase.capitalize()}: {completed:,} bytes"
            )
        emit_fn(
            "progress",
            job_id,
            phase=phase,
            percent=percent,
            bytes_completed=completed,
            bytes_total=total,
            message=message,
        )

    return report_progress, set_total_bytes


def _model_total_bytes(
    repo_id: str, revision: str | None, token: str | None
) -> int | None:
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


def _progress_tqdm_class(report_progress: ProgressReporter) -> type:
    # Hugging Face requires a tqdm subclass; keep the adapter separate from download logic.
    class DownloadProgressTqdm(hub_tqdm):
        def __init__(self, *args: Any, **kwargs: Any) -> None:
            desc = str(kwargs.get("desc", ""))
            self._reports_download = kwargs.get("unit") == "B" and desc.startswith(
                "Reconstructing"
            )
            kwargs["file"] = io.StringIO()
            kwargs["disable"] = False
            super().__init__(*args, **kwargs)

        def update(self, n: float = 1) -> bool | None:
            result = super().update(n)
            if self._reports_download:
                report_progress("download", int(self.n))
            return result

    return DownloadProgressTqdm


def _search_result(model: Any, fallback_library: str | None) -> dict[str, Any]:
    last_modified = getattr(model, "last_modified", None)
    return {
        "repo_id": model.id,
        "author": getattr(model, "author", None),
        "family": getattr(model, "family", None),
        "revision": getattr(model, "revision", None),
        "downloads": getattr(model, "downloads", 0) or 0,
        "likes": getattr(model, "likes", 0) or 0,
        "size": getattr(model, "size", 0) or 0,
        "pipeline_tag": getattr(model, "pipeline_tag", None),
        "tags": getattr(model, "tags", []) or [],
        "library_name": getattr(model, "library_name", "") or fallback_library,
        "last_modified": str(last_modified) if last_modified else None,
    }


def handle_search(
    job_id: str, config: dict[str, Any], emit_fn: Callable[..., None]
) -> None:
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
    hub_models = HfApi().list_models(
        search=query,
        filter=pipeline_tag,
        sort="downloads",
        limit=limit,
        full=False,
    )
    results = [_search_result(model, library) for model in hub_models]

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

    report_progress, set_total_bytes = _create_progress_reporter(
        job_id,
        emit_fn,
        cancel_event,
    )
    try:
        report_progress(
            "resolving",
            0,
            force=True,
            message=f"Checking file sizes for '{repo_id}'...",
        )
        try:
            total_bytes = _model_total_bytes(repo_id, revision, token)
        except Exception as e:
            total_bytes = None

        set_total_bytes(total_bytes)
        report_progress(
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
            tqdm_class=_progress_tqdm_class(report_progress),
        )

        report_progress(
            "checksum",
            0,
            0,
            force=True,
            message="Verifying downloaded files...",
        )
        checksum = _compute_dir_checksum(
            Path(downloaded_path),
            progress_fn=lambda completed, total: report_progress(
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
