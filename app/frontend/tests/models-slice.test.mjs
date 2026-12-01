import assert from "node:assert/strict";
import test from "node:test";
import { configureStore } from "@reduxjs/toolkit";
import modelsSlice, {
  downloadCancelRequested,
  downloadQueued,
  modelDeleted,
  modelsLoaded,
  searchStarted,
  workerEventReceived,
} from "../src/redux_store/slices/models.ts";

function createStore() {
  return configureStore({ reducer: modelsSlice.reducer });
}

test("replays worker events that arrive before download registration", () => {
  const store = createStore();
  store.dispatch(workerEventReceived({
    event: "progress",
    job_id: "download-1",
    phase: "download",
    percent: 37.5,
    bytes_completed: 375,
    bytes_total: 1000,
    message: "Downloading model files",
  }));
  store.dispatch(workerEventReceived({
    event: "complete",
    job_id: "download-1",
    status: "success",
    message: "Download finished",
  }));
  store.dispatch(downloadQueued({ jobId: "download-1", repoId: "owner/model" }));

  const download = store.getState().downloadsByJobId["download-1"];
  assert.equal(download.status, "completed");
  assert.equal(download.progress, 100);
  assert.equal(download.message, "Download finished");
  assert.equal(download.bytesCompleted, 375);
  assert.equal(store.getState().pendingEventsByJobId["download-1"], undefined);
});

test("replays search results that arrive before search registration", () => {
  const store = createStore();
  const models = [{ repo_id: "owner/model" }];
  store.dispatch(workerEventReceived({
    event: "search_results",
    job_id: "search-1",
    models,
  }));
  store.dispatch(searchStarted({ jobId: "search-1" }));

  assert.deepEqual(store.getState().searchResults, models);
  assert.equal(store.getState().isSearching, false);
});

test("converts legacy fractional progress to percent", () => {
  const store = createStore();
  store.dispatch(downloadQueued({ jobId: "download-2", repoId: "owner/model" }));
  store.dispatch(workerEventReceived({
    event: "progress",
    job_id: "download-2",
    progress: 0.15,
    message: "Downloading",
  }));

  assert.equal(store.getState().downloadsByJobId["download-2"].progress, 15);
});

test("synchronizes persisted model state through cancel and delete", () => {
  const store = createStore();
  const model = {
    id: "model-1",
    repo_id: "owner/model",
    revision: "main",
    family: "test",
    format: "hf-checkpoint",
    local_path: "",
    checksum: "",
    status: "downloading",
  };
  store.dispatch(modelsLoaded([model]));
  store.dispatch(downloadQueued({
    jobId: "download-3",
    modelId: model.id,
    repoId: model.repo_id,
  }));
  store.dispatch(downloadCancelRequested({ modelId: model.id }));
  assert.equal(store.getState().managedModels[0].status, "cancelling");
  assert.equal(store.getState().downloadsByJobId["download-3"].status, "cancelling");

  store.dispatch(workerEventReceived({
    event: "complete",
    job_id: "download-3",
    status: "cancelled",
  }));
  assert.equal(store.getState().managedModels[0].status, "cancelled");
  assert.equal(store.getState().downloadsByJobId["download-3"].status, "cancelled");

  store.dispatch(modelDeleted(model.id));
  assert.deepEqual(store.getState().managedModels, []);
  assert.equal(store.getState().downloadsByJobId["download-3"], undefined);
});

test("rehydrates active downloads from persisted models and replays progress", () => {
  const store = createStore();
  store.dispatch(workerEventReceived({
    event: "progress",
    job_id: "download-live",
    phase: "download",
    percent: 42,
    bytes_completed: 420,
    bytes_total: 1000,
  }));
  store.dispatch(modelsLoaded([{
    id: "model-live",
    job_id: "download-live",
    repo_id: "owner/model",
    revision: "main",
    family: "test",
    format: "hf-checkpoint",
    local_path: "",
    checksum: "",
    status: "downloading",
  }]));

  const download = store.getState().downloadsByJobId["download-live"];
  assert.equal(download.modelId, "model-live");
  assert.equal(download.progress, 42);
  assert.equal(download.bytesCompleted, 420);
});
