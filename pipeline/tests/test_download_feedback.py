import importlib.util
import io
import json
from pathlib import Path
from threading import Event, Lock
from types import SimpleNamespace

from pipeline_core.handlers import models
from pipeline_core import workers


def test_model_search_serializes_results_and_emits_completion(monkeypatch):
    class FakeHub:
        def list_models(self, **kwargs):
            assert kwargs["search"] == "wound"
            assert kwargs["limit"] == 1
            return [
                SimpleNamespace(
                    id="owner/model",
                    author="owner",
                    downloads=42,
                    likes=7,
                    library_name=None,
                    last_modified=None,
                )
            ]

    monkeypatch.setattr(models, "HfApi", FakeHub)
    events = []

    def collect(event_type, job_id, **payload):
        events.append({"event": event_type, "job_id": job_id, **payload})

    models.handle_search(
        "search-1",
        {"query": "wound", "limit": 1, "library": "transformers"},
        collect,
    )

    results = next(event for event in events if event["event"] == "search_results")
    assert results["job_id"] == "search-1"
    assert results["models"][0]["repo_id"] == "owner/model"
    assert results["models"][0]["library_name"] == "transformers"
    assert events[-1]["event"] == "complete"
    assert events[-1]["status"] == "success"


def test_download_emits_transfer_checksum_and_terminal_events(monkeypatch, tmp_path: Path):
    class FakeHub:
        def __init__(self, token=None):
            pass

        def model_info(self, repo_id, revision=None, files_metadata=False, timeout=None):
            return SimpleNamespace(siblings=[SimpleNamespace(size=100)])

    def fake_snapshot_download(**kwargs):
        progress_bar = kwargs["tqdm_class"](
            total=100,
            initial=0,
            unit="B",
            desc="Reconstructing (incomplete total...)",
        )
        progress_bar.update(40)
        progress_bar.update(60)
        progress_bar.close()
        destination = Path(kwargs["local_dir"])
        (destination / "config.json").write_bytes(b"x" * (2 * 1024 * 1024))
        return str(destination)

    monkeypatch.setattr(models, "HfApi", FakeHub)
    monkeypatch.setattr(models, "snapshot_download", fake_snapshot_download)
    events = []

    models.handle_download(
        "download-1",
        {"repo_id": "owner/model", "save_dir": str(tmp_path)},
        lambda event, job_id, **payload: events.append(
            {"event": event, "job_id": job_id, **payload}
        ),
    )

    transfer_events = [event for event in events if event.get("phase") == "download"]
    assert any(event.get("percent") == 40 for event in transfer_events)
    checksum_events = [event for event in events if event.get("phase") == "checksum"]
    assert any(event.get("percent") == 50 for event in checksum_events)
    assert events[-1]["event"] == "complete"
    assert events[-1]["job_id"] == "download-1"
    assert events[-1]["status"] == "success"
    assert events[-1]["checksum"]


def test_worker_reports_unhandled_job_exception_with_job_id(monkeypatch, capsys):
    def fail(**_kwargs):
        raise OSError("network unavailable")

    monkeypatch.setitem(workers.ACTION_HANDLERS, "test_failure", fail)
    workers.process_job(
        json.dumps({"job_id": "download-2", "action": "test_failure", "config": {}})
    )
    event = json.loads(capsys.readouterr().out.strip())
    assert event["event"] == "error"
    assert event["job_id"] == "download-2"
    assert "network unavailable" in event["message"]


def test_worker_continues_after_job_exception(monkeypatch, capsys):
    def fail(**_kwargs):
        raise RuntimeError("first job failed")

    def succeed(job_id, emit_fn, **_kwargs):
        emit_fn("complete", job_id, status="success")

    monkeypatch.setitem(workers.ACTION_HANDLERS, "test_failure", fail)
    monkeypatch.setitem(workers.ACTION_HANDLERS, "test_success", succeed)

    workers.process_job(json.dumps({"job_id": "failed", "action": "test_failure"}))
    workers.process_job(json.dumps({"job_id": "succeeded", "action": "test_success"}))
    events = [json.loads(line) for line in capsys.readouterr().out.splitlines()]

    assert [event["event"] for event in events] == ["error", "complete"]
    assert events[0]["job_id"] == "failed"
    assert events[1]["job_id"] == "succeeded"


def test_cancelled_download_emits_terminal_state_and_removes_partial_files(monkeypatch, tmp_path, capsys):
    cancel_event = Event()
    save_dir = tmp_path / "models"
    model_id = "model-123"

    class FakeHub:
        def __init__(self, token=None):
            pass

        def model_info(self, repo_id, revision=None, files_metadata=False, timeout=None):
            return SimpleNamespace(siblings=[SimpleNamespace(size=100)])

    def cancel_during_transfer(**kwargs):
        progress_bar = kwargs["tqdm_class"](
            total=100,
            initial=0,
            unit="B",
            desc="Reconstructing (incomplete total...)",
        )
        progress_bar.update(25)
        cancel_event.set()
        progress_bar.update(1)

    monkeypatch.setattr(models, "HfApi", FakeHub)
    monkeypatch.setattr(models, "snapshot_download", cancel_during_transfer)
    workers.process_job(
        json.dumps({
            "job_id": "download-cancelled",
            "action": "download_model",
            "config": {
                "model_id": model_id,
                "repo_id": "owner/model",
                "save_dir": str(save_dir),
            },
        }),
        cancel_event,
    )

    events = [json.loads(line) for line in capsys.readouterr().out.splitlines()]
    event = events[-1]
    assert event["event"] == "complete"
    assert event["job_id"] == "download-cancelled"
    assert event["status"] == "cancelled"
    assert not (save_dir / model_id).exists()


def test_worker_runtime_accepts_cancellation_while_download_runs(monkeypatch, capsys):
    main_path = Path(__file__).parents[1] / "src" / "main.py"
    spec = importlib.util.spec_from_file_location("pipeline_worker_main", main_path)
    worker_main = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(worker_main)

    cancel_seen = Event()

    def wait_for_cancel(_line, cancel_event=None):
        assert cancel_event is not None
        if cancel_event.wait(timeout=2):
            cancel_seen.set()

    monkeypatch.setattr(worker_main, "process_job", wait_for_cancel)
    monkeypatch.setattr(
        worker_main.sys,
        "stdin",
        io.StringIO(
            "\n".join(
                [
                    json.dumps({"job_id": "download-live", "action": "download_model"}),
                    json.dumps({
                        "job_id": "cancel-request",
                        "action": "cancel_download",
                        "config": {"target_job_id": "download-live"},
                    }),
                ]
            )
            + "\n"
        ),
    )

    worker_main.main()

    assert cancel_seen.is_set()
    events = [json.loads(line) for line in capsys.readouterr().out.splitlines()]
    assert any(event["event"] == "cancel_requested" for event in events)


def test_worker_runtime_searches_while_cancelled_download_is_finishing(monkeypatch, capsys):
    main_path = Path(__file__).parents[1] / "src" / "main.py"
    spec = importlib.util.spec_from_file_location("pipeline_worker_concurrency", main_path)
    worker_main = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(worker_main)

    download_cancelled = Event()
    search_started = Event()
    search_overlapped_download = Event()

    def process_job(line, cancel_event=None):
        action = json.loads(line)["action"]
        if action == "download_model":
            assert cancel_event is not None and cancel_event.wait(timeout=2)
            download_cancelled.set()
            if search_started.wait(timeout=1):
                search_overlapped_download.set()
        elif action == "search_models":
            if download_cancelled.wait(timeout=2):
                search_started.set()

    monkeypatch.setattr(worker_main, "process_job", process_job)
    monkeypatch.setattr(
        worker_main.sys,
        "stdin",
        io.StringIO(
            "\n".join(
                [
                    json.dumps({"job_id": "download-live", "action": "download_model"}),
                    json.dumps({"job_id": "search-live", "action": "search_models"}),
                    json.dumps({
                        "job_id": "cancel-request",
                        "action": "cancel_download",
                        "config": {"target_job_id": "download-live"},
                    }),
                ]
            )
            + "\n"
        ),
    )

    worker_main.main()

    assert search_overlapped_download.is_set()
    events = [json.loads(line) for line in capsys.readouterr().out.splitlines()]
    assert any(event["event"] == "cancel_requested" for event in events)


def test_worker_runtime_inspects_dataset_while_search_pool_is_busy(monkeypatch, capsys):
    main_path = Path(__file__).parents[1] / "src" / "main.py"
    spec = importlib.util.spec_from_file_location("pipeline_worker_dataset_pool", main_path)
    worker_main = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(worker_main)

    dataset_started = Event()
    search_pool_busy = Event()
    searches_saw_dataset = Event()
    search_count = 0
    search_count_lock = Lock()

    def process_job(line, cancel_event=None):
        nonlocal search_count
        action = json.loads(line)["action"]
        if action == "inspect_dataset":
            dataset_started.set()
        elif action == "search_models":
            with search_count_lock:
                search_count += 1
                pool_is_busy = search_count == 2
            if pool_is_busy:
                search_pool_busy.set()
            if dataset_started.wait(timeout=1):
                searches_saw_dataset.set()

    monkeypatch.setattr(worker_main, "process_job", process_job)
    monkeypatch.setattr(
        worker_main.sys,
        "stdin",
        io.StringIO(
            "\n".join(
                [
                    json.dumps({"job_id": "search-1", "action": "search_models"}),
                    json.dumps({"job_id": "search-2", "action": "search_models"}),
                    json.dumps({"job_id": "dataset-1", "action": "inspect_dataset"}),
                ]
            )
            + "\n"
        ),
    )

    worker_main.main()

    assert search_pool_busy.is_set()
    assert dataset_started.is_set()
    assert searches_saw_dataset.is_set()
    capsys.readouterr()
