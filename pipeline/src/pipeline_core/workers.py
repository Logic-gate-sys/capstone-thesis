import json
import sys
import threading
import traceback
from collections.abc import Callable
from threading import Event
from typing import Any

# Import modular handlers
from pipeline_core.handlers import baseline, datasets, models, preparation

_emit_lock = threading.Lock()


def emit(event_type: str, job_id: str, **kwargs: Any):
    """Helper to emit a structured JSONL event to Go."""
    payload = {"event": event_type, "job_id": job_id, **kwargs}
    with _emit_lock:
        print(json.dumps(payload))
        sys.stdout.flush()


# Command Dispatch Registry
ACTION_HANDLERS: dict[str, Callable] = {
    "search_models": models.handle_search,
    "download_model": models.handle_download,
    "inspect_dataset": datasets.handle_inspect_dataset,
    "prepare_dataset": preparation.handle_prepare_dataset,
    "run_baseline": baseline.handle_run_baseline,
}


def process_job(line: str, cancel_event: Event | None = None) -> None:
  """
  The main process for jobs. This spins up a function for each job that needs it.
  Streams feedbacks back to be sent to stdout.
  """
  job_id = "unknown"
  try:
      job = json.loads(line)
      job_id = job.get("job_id", "unknown")
      action = job.get("action")
      config = job.get("config", {})

      handler = ACTION_HANDLERS.get(action)
      if not handler:
          emit(event_type="error", job_id=job_id, message=f"Unknown action: {action}")
          return

      if action == "download_model":
          handler(job_id=job_id,config=config,emit_fn=emit,cancel_event=cancel_event)
      else:
          handler(job_id=job_id, config=config, emit_fn=emit)

  except models.DownloadCancelled as e:
      emit(event_type="complete",job_id=job_id,status="cancelled",message=str(e))

  except Exception as e:
      tb = traceback.format_exc()
      emit(event_type="error",job_id=job_id,message=f"{type(e).__name__}: {e}",traceback=tb)
