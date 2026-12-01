import { createSlice, type PayloadAction } from "@reduxjs/toolkit";

export interface ModelSearchResult {
  repo_id: string;
  revision?: string | null;
  family?: string | null;
  pipeline_tag?: string | null;
  library_name?: string | null;
  downloads?: number | null;
  likes?: number | null;
  tags?: string[];
}

export interface ManagedModel {
  id: string;
  job_id?: string;
  repo_id: string;
  revision: string;
  family: string;
  format: string;
  local_path: string;
  checksum: string;
  status: "downloading" | "cancelling" | "cancelled" | "failed" | "ready";
}

export interface DownloadJobState {
  jobId: string;
  modelId?: string;
  repoId: string;
  status: "idle" | "downloading" | "cancelling" | "completed" | "cancelled" | "failed";
  progress: number | null;
  phase: string;
  message?: string;
  bytesCompleted?: number;
  bytesTotal?: number;
  artifactPath?: string;
  checksum?: string;
  error?: string;
}

export interface WorkerEventPayload {
  event: "ready" | "search_results" | "progress" | "artifact" | "complete" | "error" | "log" | "cancel_requested" | "cancel_rejected";
  job_id?: string;
  models?: ModelSearchResult[];
  percent?: number | null;
  progress?: number | null;
  phase?: string;
  bytes_completed?: number;
  bytes_total?: number | null;
  message?: string;
  path?: string;
  artifact_type?: string;
  checksum?: string;
  status?: string;
  repo_id?: string;
}

interface ModelsState {
  searchJobId: string | null;
  isSearching: boolean;
  searchResults: ModelSearchResult[];
  searchError: string | null;
  downloadsByJobId: Record<string, DownloadJobState>;
  managedModels: ManagedModel[];
  pendingEventsByJobId: Record<string, WorkerEventPayload[]>;
}

const initialState: ModelsState = {
  searchJobId: null,
  isSearching: false,
  searchResults: [],
  searchError: null,
  downloadsByJobId: {},
  managedModels: [],
  pendingEventsByJobId: {},
};

const maxPendingJobs = 32;
const maxPendingEvents = 16;

function applyWorkerEvent(state: ModelsState, ev: WorkerEventPayload) {
  const jobId = ev.job_id ?? "";
  switch (ev.event) {
    case "search_results":
      if (jobId === state.searchJobId) {
        state.searchResults = ev.models ?? [];
        state.isSearching = false;
        state.searchError = null;
      }
      break;
    case "progress": {
      const download = state.downloadsByJobId[jobId];
      if (!download) return;
      const eventPercent = ev.percent ?? ev.progress;
      if (eventPercent != null && Number.isFinite(eventPercent)) {
        const percent = ev.percent == null && eventPercent <= 1
          ? eventPercent * 100
          : eventPercent;
        download.progress = Math.max(0, Math.min(100, percent));
      }
      if (ev.phase) download.phase = ev.phase;
      if (ev.message) download.message = ev.message;
      if (ev.bytes_completed != null) download.bytesCompleted = ev.bytes_completed;
      if (ev.bytes_total != null) download.bytesTotal = ev.bytes_total;
      break;
    }
    case "artifact": {
      const download = state.downloadsByJobId[jobId];
      if (!download) return;
      if (ev.path) download.artifactPath = ev.path;
      if (ev.checksum) download.checksum = ev.checksum;
      break;
    }
    case "cancel_requested": {
      const download = state.downloadsByJobId[jobId];
      if (!download) return;
      download.status = "cancelling";
      download.phase = "cancelling";
      download.message = ev.message ?? "Cancellation requested.";
      const model = state.managedModels.find((item) => item.id === download.modelId);
      if (model) model.status = "cancelling";
      break;
    }
    case "cancel_rejected": {
      const download = state.downloadsByJobId[jobId];
      if (download) download.message = ev.message ?? "The download has already finished.";
      break;
    }
    case "complete": {
      if (jobId === state.searchJobId) state.isSearching = false;
      const download = state.downloadsByJobId[jobId];
      if (!download) return;
      download.status = ev.status === "success"
        ? "completed"
        : ev.status === "cancelled" ? "cancelled" : "failed";
      download.phase = download.status;
      download.message = ev.message ?? download.message;
      if (download.status === "completed") download.progress = 100;
      const model = state.managedModels.find((item) => item.id === download.modelId);
      if (model) {
        model.status = download.status === "completed"
          ? "ready"
          : download.status === "cancelled" ? "cancelled" : "failed";
      }
      break;
    }
    case "error": {
      if (jobId === state.searchJobId) {
        state.isSearching = false;
        state.searchError = ev.message ?? "Model search failed";
      }
      const download = state.downloadsByJobId[jobId];
      if (!download) return;
      download.status = "failed";
      download.phase = "failed";
      download.error = ev.message ?? "Download failed";
      download.message = download.error;
      const model = state.managedModels.find((item) => item.id === download.modelId);
      if (model) model.status = "failed";
      break;
    }
  }
}

function replayPendingEvents(state: ModelsState, jobId: string) {
  const events = state.pendingEventsByJobId[jobId];
  if (!events) return;
  delete state.pendingEventsByJobId[jobId];
  for (const event of events) applyWorkerEvent(state, event);
}

const modelsSlice = createSlice({
  name: "models",
  initialState,
  reducers: {
    searchStarted(state, action: PayloadAction<{ jobId: string }>) {
      state.searchJobId = action.payload.jobId;
      state.isSearching = true;
      state.searchError = null;
      replayPendingEvents(state, action.payload.jobId);
    },
    searchFailed(state, action: PayloadAction<string>) {
      state.isSearching = false;
      state.searchError = action.payload;
    },
    modelsLoaded(state, action: PayloadAction<ManagedModel[]>) {
      state.managedModels = action.payload;
      for (const model of state.managedModels) {
        if (!model.job_id || state.downloadsByJobId[model.job_id]) continue;
        const statuses = {
          downloading: "downloading",
          cancelling: "cancelling",
          cancelled: "cancelled",
          failed: "failed",
          ready: "completed",
        } as const;
        state.downloadsByJobId[model.job_id] = {
          jobId: model.job_id,
          modelId: model.id,
          repoId: model.repo_id,
          status: statuses[model.status],
          progress: model.status === "ready" ? 100 : null,
          phase: model.status,
          message: model.status === "downloading" ? "Resuming download updates…" : undefined,
        };
        replayPendingEvents(state, model.job_id);
      }

      const modelsById = new Map(state.managedModels.map((model) => [model.id, model]));
      for (const download of Object.values(state.downloadsByJobId)) {
        if (!download.modelId) continue;
        const model = modelsById.get(download.modelId);
        if (!model) continue;
        const statuses = {
          downloading: "downloading",
          cancelling: "cancelling",
          cancelled: "cancelled",
          failed: "failed",
          ready: "completed",
        } as const;
        download.status = statuses[model.status];
        if (download.status === "completed") download.progress = 100;
      }
    },
    modelDeleted(state, action: PayloadAction<string>) {
      state.managedModels = state.managedModels.filter((model) => model.id !== action.payload);
      for (const [jobId, download] of Object.entries(state.downloadsByJobId)) {
        if (download.modelId === action.payload) delete state.downloadsByJobId[jobId];
      }
    },
    downloadCancelRequested(state, action: PayloadAction<{ modelId: string }>) {
      for (const download of Object.values(state.downloadsByJobId)) {
        if (download.modelId === action.payload.modelId) {
          download.status = "cancelling";
          download.phase = "cancelling";
        }
      }
      const model = state.managedModels.find((item) => item.id === action.payload.modelId);
      if (model) model.status = "cancelling";
    },
    downloadQueued(state, action: PayloadAction<{ jobId: string; repoId: string; modelId?: string }>) {
      state.downloadsByJobId[action.payload.jobId] = {
        jobId: action.payload.jobId,
        modelId: action.payload.modelId,
        repoId: action.payload.repoId,
        status: "downloading",
        progress: null,
        phase: "starting",
        message: "Starting download…",
      };
      replayPendingEvents(state, action.payload.jobId);
    },
    workerEventReceived(state, action: PayloadAction<WorkerEventPayload>) {
      const event = action.payload;
      const jobId = event.job_id;
      if (!jobId) return;

      const isRegistered = jobId === state.searchJobId || Boolean(state.downloadsByJobId[jobId]);
      if (isRegistered) {
        applyWorkerEvent(state, event);
        return;
      }

      if (!["progress", "search_results", "artifact", "complete", "error", "cancel_requested", "cancel_rejected"].includes(event.event)) return;
      const pending = state.pendingEventsByJobId[jobId] ?? [];
      pending.push(event);
      state.pendingEventsByJobId[jobId] = pending.slice(-maxPendingEvents);

      const pendingJobs = Object.keys(state.pendingEventsByJobId);
      if (pendingJobs.length > maxPendingJobs) {
        delete state.pendingEventsByJobId[pendingJobs[0]];
      }
    },
  },
});

export const {
  searchStarted,
  searchFailed,
  modelsLoaded,
  modelDeleted,
  downloadCancelRequested,
  downloadQueued,
  workerEventReceived,
} = modelsSlice.actions;
export default modelsSlice;
