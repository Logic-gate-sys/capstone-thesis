import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import { Boxes, Download, Plus, Search, Trash2, X } from 'lucide-react'
import { Events } from '@wailsio/runtime'
import { PageIntro } from '../components/PageIntro'
import {
  CancelModelDownload,
  DeleteModel,
  ListModels,
  SearchModels,
  StartModelDownload,
} from '../../bindings/app/internal/services/modelservice'
import { WorkerEvent } from '../../bindings/events'
import { useAppDispatch, useAppSelector } from '../hooks'
import {
  downloadCancelRequested,
  downloadQueued,
  modelDeleted,
  modelsLoaded,
  searchFailed,
  searchStarted,
  workerEventReceived,
  type ManagedModel,
} from '../redux_store/store'
import { unwrapWorkerPayload } from '../utils/worker';



export function ModelsPage() {
  const dispatch = useAppDispatch()
  const { isSearching, searchResults, searchError, downloadsByJobId, managedModels } = useAppSelector((state) => state.models)
  const [query, setQuery] = useState('Qwen2-VL-1.5B')
  const [requestError, setRequestError] = useState<string | null>(null)
  const [startingDownloads, setStartingDownloads] = useState<string[]>([])
  const [deletingModels, setDeletingModels] = useState<string[]>([])
  const [pendingDelete, setPendingDelete] = useState<ManagedModel | null>(null)
  const modelRefreshSequence = useRef(0)
  const deleteCancelButton = useRef<HTMLButtonElement>(null)

  const refreshModels = useCallback(async () => {
    const sequence = ++modelRefreshSequence.current
    try {
      const models = await ListModels()
      if (sequence !== modelRefreshSequence.current) return
      dispatch(modelsLoaded((models ?? []).map((model) => ({
        ...model,
        status: model.status as ManagedModel['status'],
      }))))
    } catch (error) {
      if (sequence !== modelRefreshSequence.current) return
      setRequestError(`Could not load local models: ${error instanceof Error ? error.message : String(error)}`)
    }
  }, [dispatch])

  useEffect(() => {
    void refreshModels()
    const unsubscribe = Events.On(WorkerEvent, (rawEvent) => {
      const payload = unwrapWorkerPayload(rawEvent)
      if (payload?.event) {
        dispatch(workerEventReceived(payload))
        if (['artifact', 'complete', 'error', 'cancel_requested', 'cancel_rejected'].includes(payload.event)) {
          void refreshModels()
        }
      }
    })
    return () => {
      if (typeof unsubscribe === 'function') unsubscribe()
    }
  }, [dispatch, refreshModels])

  const runSearch = async () => {
    const trimmed = query.trim()
    if (!trimmed) return
    setRequestError(null)
    try {
      const jobId = await SearchModels(trimmed, '', '', 20)
      if (!jobId) throw new Error('The model search did not return a job ID.')
      dispatch(searchStarted({ jobId }))
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      dispatch(searchFailed(message))
    }
  }

  const handleSearchSubmit = async (e: FormEvent) => {
    e.preventDefault()
    await runSearch()
  }

  const handleDownload = async (repoId: string, revision: string, family: string) => {
    setRequestError(null)
    setStartingDownloads((current) => current.includes(repoId) ? current : [...current, repoId])
    try {
      const res = await StartModelDownload(repoId, revision, family)
      const jobId = typeof res?.job_id === 'string' ? res.job_id : ''
      const model = res?.model
      const modelId = model && typeof model === 'object' && 'id' in model && typeof model.id === 'string'
        ? model.id
        : ''
      if (!jobId || !modelId) throw new Error('The download request did not return a model and job ID.')
      dispatch(downloadQueued({ jobId, repoId, modelId }))
      await refreshModels()
    } catch (error) {
      setRequestError(`Could not start download for ${repoId}: ${error instanceof Error ? error.message : String(error)}`)
    } finally {
      setStartingDownloads((current) => current.filter((id) => id !== repoId))
    }
  }

  const handleCancelModel = async (modelId: string) => {
    setRequestError(null)
    try {
      await CancelModelDownload(modelId)
      dispatch(downloadCancelRequested({ modelId }))
      await refreshModels()
    } catch (error) {
      setRequestError(`Could not cancel model download: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  const handleDeleteModel = async () => {
    if (!pendingDelete || deletingModels.includes(pendingDelete.id)) return
    const modelId = pendingDelete.id
    setRequestError(null)
    setDeletingModels((current) => current.includes(modelId) ? current : [...current, modelId])
    try {
      await DeleteModel(modelId)
      dispatch(modelDeleted(modelId))
      setPendingDelete(null)
      await refreshModels()
    } catch (error) {
      setRequestError(`Could not delete model: ${error instanceof Error ? error.message : String(error)}`)
    } finally {
      setDeletingModels((current) => current.filter((id) => id !== modelId))
    }
  }

  useEffect(() => {
    if (!pendingDelete) return
    deleteCancelButton.current?.focus()
  }, [pendingDelete])

  useEffect(() => {
    if (!pendingDelete) return
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !deletingModels.includes(pendingDelete.id)) {
        setPendingDelete(null)
      }
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [deletingModels, pendingDelete])

  return (
    <>
      <PageIntro
        eyebrow="MODEL REGISTRY"
        title="Models"
        description="Browse and cache Hugging Face checkpoints. Runtime compatibility is verified separately."
        action={
          <button
            type="button"
            className="flex h-12 items-center gap-2 rounded-full bg-[#25283a] px-5 text-[16px] font-bold text-white shadow-[0_8px_18px_rgba(37,40,58,.18)] disabled:opacity-60"
            onClick={() => void runSearch()}
            disabled={isSearching}
          >
            <Plus size={15} /> {isSearching ? 'Searching...' : 'Search Hub'}
          </button>
        }
      />

      <div className="mb-5 flex items-start gap-3 rounded-[20px] border border-[#dfe5ff] bg-[linear-gradient(110deg,#f1f3ff,#fff)] px-4 py-4 sm:px-5">
        <span className="mt-0.5 grid size-8 shrink-0 place-items-center rounded-xl bg-[#e4e9ff] text-[#5367d8]"><Boxes size={17} /></span>
        <div className="min-w-0">
          <p className="text-[13px] font-bold text-[#35416f]">Checkpoint storage is not an inference runtime</p>
          <p className="mt-1 text-[12px] leading-5 text-[#747d9c]">Downloads are stored as Hugging Face snapshots. GGUF models and their vision projector files require a compatible llama.cpp runtime; this registry does not launch that runtime yet.</p>
        </div>
      </div>

      <form onSubmit={handleSearchSubmit} className="mb-5 flex h-12 items-center gap-3 rounded-[18px] border border-[#e0e3ea] bg-white px-4 shadow-[0_8px_20px_rgba(37,40,58,.055)]">
        <Search size={18} className="text-[#9299aa]" />
        <input
          type="text"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search Hugging Face models (e.g., Qwen2-VL)..."
          aria-label="Search Hugging Face models"
          className="min-w-0 flex-1 bg-transparent text-[15px] outline-none"
        />
        <button type="submit" className="h-9 rounded-full bg-[#25283a] px-5 text-[14px] font-bold text-white disabled:opacity-60" disabled={isSearching}>
          {isSearching ? 'Searching...' : 'Search'}
        </button>
      </form>

      {(requestError || searchError) && (
        <p role="alert" className="mb-5 rounded-[18px] border border-[#e0e3ea] bg-white px-5 py-4 text-[15px] font-bold text-[#697187]">
          {requestError ?? searchError}
        </p>
      )}

      {managedModels.length > 0 && (
        <section className="mb-8" aria-labelledby="local-models-heading">
          <div className="mb-4 flex items-center justify-between">
            <h2 id="local-models-heading" className="text-[17px] font-bold tracking-wide text-[#697187]">LOCAL MODELS</h2>
            <span className="text-[14px] text-[#9299aa]">{managedModels.length} model{managedModels.length === 1 ? '' : 's'}</span>
          </div>
          <div className="grid grid-cols-1 gap-5 md:grid-cols-2 xl:grid-cols-3">
            {managedModels.map((model) => {
              const download = Object.values(downloadsByJobId).find((item) => item.modelId === model.id)
              const isActive = model.status === 'downloading' || model.status === 'cancelling'
              return (
                <article key={model.id} className="rounded-[28px] border border-[#e0e3ea] bg-[linear-gradient(145deg,#fff,#fafbfc)] p-6 shadow-[0_14px_30px_rgba(37,40,58,.09),0_1px_0_rgba(255,255,255,.95)_inset]">
                  <div className="mb-5 grid size-12 place-items-center rounded-[15px] bg-[#25283a] text-white">
                    <Boxes size={21} strokeWidth={1.7} />
                  </div>
                  <div className="flex items-center justify-between gap-3">
                    <span className="rounded-full bg-[#f1f3f6] px-3 py-1.5 text-[13px] font-bold">{model.status.toUpperCase()}</span>
                    {isActive ? (
                      <button
                        type="button"
                        className="flex h-9 items-center gap-2 rounded-full border border-[#e0e3ea] px-3 text-[14px] font-bold text-[#697187] disabled:opacity-50"
                        onClick={() => void handleCancelModel(model.id)}
                        disabled={model.status === 'cancelling'}
                        aria-label={`Cancel download of ${model.repo_id}`}
                      >
                        <X size={14} /> {model.status === 'cancelling' ? 'Cancelling…' : 'Cancel'}
                      </button>
                    ) : (
                      <button
                        type="button"
                        className="grid size-9 place-items-center rounded-full text-[#9299aa] hover:bg-[#f1f3f6]"
                        onClick={() => { setRequestError(null); setPendingDelete(model) }}
                        disabled={deletingModels.includes(model.id)}
                        aria-label={`Delete ${model.repo_id}`}
                      >
                        <Trash2 size={16} />
                      </button>
                    )}
                  </div>
                  <h3 className="mt-4 break-all text-[16px] font-bold">{model.repo_id}</h3>
                  <p className="mt-2 text-[14px] text-[#9299aa]">{model.revision || 'main'} · {model.family}</p>
                  {download && isActive && (
                    <>
                      <p className="mt-3 text-[14px] text-[#9299aa]">{download.message ?? download.phase}</p>
                      <div className="mt-3 h-2 overflow-hidden rounded-full bg-[#e7eaf0]">
                        <div
                          className={`h-full rounded-full bg-[#25283a] transition-all ${download.progress == null ? 'w-1/3 animate-pulse' : ''}`}
                          style={download.progress == null ? undefined : { width: `${download.progress}%` }}
                        />
                      </div>
                      <div className="mt-2 flex justify-between text-[13px] text-[#9299aa]">
                        <span>{download.progress == null ? download.phase : `${download.progress.toFixed(1)}%`}</span>
                        <span>{download.phase === 'download' && download.bytesCompleted != null
                          ? `${formatBytes(download.bytesCompleted)}${download.bytesTotal ? ` / ${formatBytes(download.bytesTotal)}` : ' received'}`
                          : download.phase === 'checksum' ? 'Verifying checksum' : ''}</span>
                      </div>
                    </>
                  )}
                  {download?.error && !isActive && (
                    <p className="mt-3 text-[14px] text-[#9299aa]">{download.error}</p>
                  )}
                  {model.local_path && (
                    <p className="mt-3 break-all text-[13px] text-[#9299aa]">{model.local_path}</p>
                  )}
                  {model.checksum && (
                    <p className="mt-3 border-t border-[#edf0f4] pt-3 text-[13px] text-[#9299aa]">SHA: {model.checksum.slice(0, 12)}</p>
                  )}
                </article>
              )
            })}
          </div>
        </section>
      )}

      <section className="grid grid-cols-1 gap-5 md:grid-cols-2 xl:grid-cols-3">
        {searchResults.map((model) => {
          const revision = model.revision || 'main'
          const existingModel = [...managedModels].reverse().find(
            (item) => item.repo_id === model.repo_id && item.revision === revision,
          )
          const matchingDownload = Object.values(downloadsByJobId).find(
            (download) => download.repoId === model.repo_id &&
              (!existingModel || download.modelId === existingModel.id),
          )
          const alreadyDownloaded = existingModel?.status === 'ready'
          const downloading = existingModel?.status === 'downloading' || existingModel?.status === 'cancelling'
          const queued = matchingDownload?.status === 'downloading' || matchingDownload?.status === 'cancelling'
          return (
            <div key={model.repo_id} className="rounded-[28px] border border-[#e0e3ea] bg-[linear-gradient(145deg,#fff,#fafbfc)] p-6 shadow-[0_14px_30px_rgba(37,40,58,.09),0_1px_0_rgba(255,255,255,.95)_inset]">
              <div className="mb-5 grid size-12 place-items-center rounded-[15px] bg-[#25283a] text-white">
                <Boxes size={21} strokeWidth={1.7} />
              </div>
              <div className="flex items-center justify-between gap-3">
                <span className="max-w-[55%] truncate rounded-full bg-[#f1f3f6] px-3 py-1.5 text-[13px] font-bold">
                  {model.pipeline_tag ?? 'MODEL'}
                </span>
                <button
                  type="button"
                  className="flex h-9 shrink-0 items-center gap-2 rounded-full bg-[#25283a] px-3 text-[14px] font-bold text-white disabled:opacity-60"
                  onClick={() => void handleDownload(model.repo_id, revision, model.family ?? 'unknown')}
                  disabled={alreadyDownloaded || downloading || queued || startingDownloads.includes(model.repo_id)}
                >
                  <Download size={14} />
                  {startingDownloads.includes(model.repo_id)
                    ? 'Starting…'
                    : alreadyDownloaded
                    ? 'Downloaded'
                    : downloading
                    ? matchingDownload?.progress == null
                      ? existingModel?.status === 'cancelling' ? 'Cancelling…' : 'Downloading…'
                      : `${matchingDownload.progress.toFixed(1)}%`
                    : matchingDownload?.status === 'downloading' || matchingDownload?.status === 'cancelling'
                    ? matchingDownload.progress == null ? 'Working…' : `${matchingDownload.progress.toFixed(1)}%`
                    : 'Download'}
                </button>
              </div>
              <h3 className="mt-4 wrap-break-words text-[16px] font-bold">{model.repo_id}</h3>
              <p className="mt-2 text-[14px] text-[#9299aa]">{model.library_name ?? 'Hugging Face Checkpoint'}</p>
              <div className="mt-4 flex flex-wrap gap-2">
                {(model.tags ?? []).slice(0, 3).map((tag) => (
                  <span key={tag} className="max-w-full truncate rounded-full border border-[#edf0f4] px-3 py-1.5 text-[12px] font-bold">{tag}</span>
                ))}
              </div>
              <div className="mt-5 flex justify-between border-t border-[#edf0f4] pt-4 text-[13px] text-[#9299aa]">
                <span className="text-[13px]">Downloads: {model.downloads ?? 0}</span>
                <span className="text-[13px]">Likes: {model.likes ?? 0}</span>
              </div>
            </div>
          )
        })}

        <div
          className="flex min-h-55 cursor-pointer flex-col items-center justify-center rounded-[28px] border border-dashed border-[#d9dde6] bg-[#fafbfc] text-[#9299aa] shadow-[0_8px_20px_rgba(37,40,58,.035)_inset]"
          onClick={() => void runSearch()}
          role="button"
          tabIndex={0}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault()
              void runSearch()
            }
          }}
        >
          <Plus size={26} />
          <strong className="mt-3 text-[16px] text-[#697187]">Search or register another model</strong>
          <small className="mt-2 text-[13px]">Query Hugging Face or import a checkpoint artifact</small>
        </div>
      </section>

      {pendingDelete && (
        <div
          className="fixed inset-0 z-[60] grid place-items-center bg-[#25283a]/40 p-5"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget && !deletingModels.includes(pendingDelete.id)) {
              setPendingDelete(null)
            }
          }}
        >
          <section
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="delete-model-title"
            aria-describedby="delete-model-description"
            className="w-full max-w-[520px] overflow-hidden rounded-[22px] border border-[#dfe3ea] bg-white shadow-[0_20px_60px_rgba(37,40,58,.2)]"
          >
            <div className="flex items-start gap-4 p-6 sm:p-7">
              <div className="grid size-11 shrink-0 place-items-center rounded-[13px] border border-[#e7eaf0] bg-[#f7f8fa] text-[#25283a]">
                <Trash2 size={20} strokeWidth={1.8} />
              </div>
              <div className="min-w-0 flex-1">
                <h2 id="delete-model-title" className="text-[22px] font-bold">Delete local model</h2>
                <p id="delete-model-description" className="mt-2 text-[15px] leading-6 text-[#697187]">
                  This removes the model record and downloaded files from this computer. This cannot be undone.
                </p>
                <p className="mt-4 break-all rounded-[12px] border border-[#e7eaf0] bg-[#fafbfc] px-4 py-3 text-[14px] font-bold text-[#25283a]">
                  {pendingDelete.repo_id}
                </p>
              </div>
            </div>
            {requestError && (
              <p role="alert" className="mx-7 mb-5 rounded-xl border border-[#e7eaf0] bg-[#f7f8fa] px-4 py-3 text-[14px] font-semibold text-[#4c5366]">
                {requestError}
              </p>
            )}
            <div className="flex justify-end gap-3 border-t border-[#edf0f4] bg-white px-6 py-4 sm:px-7">
              <button
                ref={deleteCancelButton}
                type="button"
                className="h-11 rounded-xl border border-[#dfe3ea] bg-white px-5 text-[14px] font-bold text-[#4c5366] hover:bg-[#f7f8fa] disabled:opacity-60"
                onClick={() => setPendingDelete(null)}
                disabled={deletingModels.includes(pendingDelete.id)}
              >
                Cancel
              </button>
              <button
                type="button"
                className="flex h-11 items-center gap-2 rounded-xl bg-[#25283a] px-5 text-[14px] font-bold text-white hover:bg-[#34384d] disabled:opacity-60"
                onClick={() => void handleDeleteModel()}
                disabled={deletingModels.includes(pendingDelete.id)}
              >
                <Trash2 size={17} />
                {deletingModels.includes(pendingDelete.id) ? 'Deleting…' : 'Delete model'}
              </button>
            </div>
          </section>
        </div>
      )}
    </>
  )
}

function formatBytes(bytes: number) {
  if (bytes < 1024) return `${bytes} B`
  const units = ['KB', 'MB', 'GB', 'TB']
  let value = bytes / 1024
  let unitIndex = 0
  while (value >= 1024 && unitIndex < units.length - 1) {
    value /= 1024
    unitIndex += 1
  }
  return `${value.toFixed(1)} ${units[unitIndex]}`
}
