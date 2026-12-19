import json
import sys
import threading
from concurrent.futures import ThreadPoolExecutor

from pipeline_core.workers import emit, process_job


def main():
    """
    Main entry point of all events. Decode json lines sent into Stdin and
    pass line into process_job function. Runs when there's event in the stdin
    """
    print(json.dumps({"event": "ready", "workflow": "started"}))
    sys.stdout.flush()  # ensure python sends event out

    cancel_events: dict[str, threading.Event] = {}
    cancel_events_lock = threading.Lock()

    with (
        ThreadPoolExecutor(max_workers=1, thread_name_prefix="model-download") as download_executor,
        ThreadPoolExecutor(max_workers=2, thread_name_prefix="model-search") as search_executor,
        ThreadPoolExecutor(max_workers=1, thread_name_prefix="dataset-inspection") as dataset_executor,
    ):
        for line in sys.stdin:
            line = line.strip()
            if not line:
                continue
            # Try decoding the JSONL load sent through stdin
            try:
                job = json.loads(line)
            except json.JSONDecodeError:
                search_executor.submit(process_job, line)
                continue

            if not isinstance(job, dict):
                search_executor.submit(process_job, line)
                continue

            job_id = job.get("job_id", "unknown")
            if not isinstance(job_id, str):
                job_id = "unknown"
            action = job.get("action")
            config = job.get("config", {})
            if not isinstance(config, dict):
                config = {}
            if action == "cancel_download":
                target_job_id = config.get("target_job_id")
                if not isinstance(target_job_id, str) or not target_job_id:
                    emit("error", job_id, message="Missing target_job_id for cancellation.")
                    continue
                with cancel_events_lock:
                    cancel_event = cancel_events.get(target_job_id)
                    if cancel_event is not None:
                        cancel_event.set()
                if cancel_event is None:
                    emit(
                        "cancel_rejected",
                        target_job_id,
                        message="The download is no longer active.",
                    )
                else:
                    emit(
                        "cancel_requested",
                        target_job_id,
                        message="Cancellation requested.",
                    )
                continue

            cancel_event = threading.Event() if action == "download_model" else None
            if cancel_event is not None:
                with cancel_events_lock:
                    cancel_events[job_id] = cancel_event

            if action == "download_model":
                executor = download_executor
            elif action in {"inspect_dataset", "prepare_dataset"}:
                executor = dataset_executor
            else:
                executor = search_executor
            future = executor.submit(process_job, line, cancel_event)
            if cancel_event is not None:
                def remove_cancel_event(_future, target=job_id, event=cancel_event):
                    with cancel_events_lock:
                        if cancel_events.get(target) is event:
                            del cancel_events[target]

                future.add_done_callback(remove_cancel_event)


if __name__ == "__main__":
    main()
