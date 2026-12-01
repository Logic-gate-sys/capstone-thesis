import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react'
import { Dialogs, Events } from '@wailsio/runtime'
import { AlertCircle, Check, Database, FolderOpen, Plus, RotateCw, Search, X } from 'lucide-react'
import { RegisterDataset, ListDatasets, RefreshDataset } from '../../bindings/app/internal/services/datasetservice'
import { DatasetSourceType, type DatasetRecord, type DatasetSourceConfig } from '../../bindings/app/internal/store/models'
import { WorkerEvent } from '../../bindings/events'
import { PageIntro } from '../components/PageIntro'
import { unwrapWorkerPayload } from '../utils/worker'

const sourceTypes: { value: DatasetSourceType; label: string }[] = [
  { value: DatasetSourceType.LocalImageFolder, label: 'Image folder' },
  { value: DatasetSourceType.ImageManifest, label: 'CSV / JSON manifest' },
  { value: DatasetSourceType.HuggingFace, label: 'Hugging Face dataset' },
]

export function DatasetsPage() {
  const [datasets, setDatasets] = useState<DatasetRecord[]>([])
  const [query, setQuery] = useState('')
  const [loading, setLoading] = useState(true)
  const [dialogOpen, setDialogOpen] = useState(false)
  const [saving, setSaving] = useState(false)
  const [refreshing, setRefreshing] = useState<string[]>([])
  const [error, setError] = useState<string | null>(null)
  const [name, setName] = useState('')
  const [caseName, setCaseName] = useState('')
  const [sourceType, setSourceType] = useState<DatasetSourceType>(DatasetSourceType.LocalImageFolder)
  const [sourceUri, setSourceUri] = useState('')
  const [revision, setRevision] = useState('main')
  const [imageColumn, setImageColumn] = useState('image')
  const [labelColumn, setLabelColumn] = useState('label')
  const [splitColumn, setSplitColumn] = useState('')
  const [subset, setSubset] = useState('')

  const refreshDatasets = useCallback(async () => {
    try {
      const response = await ListDatasets()
      setDatasets(response ?? [])
      setError(null)
    } catch (reason) {
      setError(`Could not load datasets: ${reason instanceof Error ? reason.message : String(reason)}`)
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void refreshDatasets()
    const unsubscribe = Events.On(WorkerEvent, (rawEvent) => {
      const payload = unwrapWorkerPayload(rawEvent)
      if (payload?.event === 'complete' || payload?.event === 'error') {
        void refreshDatasets()
      }
    })
    return () => {
      if (typeof unsubscribe === 'function') unsubscribe()
    }
  }, [refreshDatasets])

  const filteredDatasets = useMemo(() => {
    const normalizedQuery = query.trim().toLowerCase()
    return datasets.filter((dataset) =>
      !normalizedQuery ||
      dataset.name.toLowerCase().includes(normalizedQuery) ||
      dataset.case_name.toLowerCase().includes(normalizedQuery) ||
      dataset.source_uri.toLowerCase().includes(normalizedQuery),
    )
  }, [datasets, query])

  const chooseSource = async () => {
    const isFolder = sourceType === 'local_folder'
    try {
      const selected = await Dialogs.OpenFile({
        Title: isFolder ? 'Choose an image dataset folder' : 'Choose a dataset manifest',
        CanChooseDirectories: isFolder,
        CanChooseFiles: !isFolder,
        AllowsMultipleSelection: false,
        AllowsOtherFiletypes: true,
        Filters: isFolder ? [] : [{ DisplayName: 'Dataset manifests', Pattern: '*.csv;*.json;*.jsonl;*.ndjson' }],
      })
      if (typeof selected === 'string' && selected) setSourceUri(selected)
    } catch (reason) {
      setError(`Could not open the file picker: ${reason instanceof Error ? reason.message : String(reason)}`)
    }
  }

  const handleRegister = async (event: FormEvent) => {
    event.preventDefault()
    setSaving(true)
    setError(null)
    try {
      const config: DatasetSourceConfig = {
        image_column: imageColumn.trim(),
        label_column: labelColumn.trim(),
        split_column: splitColumn.trim(),
        subset: subset.trim(),
        revision: revision.trim(),
      }
      await RegisterDataset({
        name: name.trim(),
        case_name: caseName.trim(),
        source_type: sourceType,
        source_uri: sourceUri.trim(),
        revision: revision.trim(),
        config,
      })
      setDialogOpen(false)
      setName('')
      setSourceUri('')
      await refreshDatasets()
    } catch (reason) {
      setError(`Could not register dataset: ${reason instanceof Error ? reason.message : String(reason)}`)
    } finally {
      setSaving(false)
    }
  }

  const handleRefresh = async (dataset: DatasetRecord) => {
    setRefreshing((current) => [...current, dataset.id])
    setError(null)
    try {
      await RefreshDataset(dataset.id)
      await refreshDatasets()
    } catch (reason) {
      setError(`Could not validate a new version of ${dataset.name}: ${reason instanceof Error ? reason.message : String(reason)}`)
    } finally {
      setRefreshing((current) => current.filter((id) => id !== dataset.id))
    }
  }

  const selectedSource = sourceTypes.find((source) => source.value === sourceType)?.label
  const pathSource = sourceType !== DatasetSourceType.HuggingFace

  return (
    <>
      <PageIntro
        eyebrow="DATA REGISTRY"
        title="Datasets"
        description="Register case-specific image data, validate its labels, and keep each source revision traceable."
        action={
          <button
            type="button"
            className="flex h-12 items-center gap-2 rounded-full bg-[#25283a] px-5 text-[16px] font-bold text-white shadow-[0_8px_18px_rgba(37,40,58,.18)]"
            onClick={() => { setError(null); setDialogOpen(true) }}
          >
            <Plus size={18} /> Register dataset
          </button>
        }
      />

      {error && (
        <p role="alert" className="mb-5 flex items-start gap-3 rounded-[18px] border border-[#e0e3ea] bg-white px-5 py-4 text-[15px] font-semibold text-[#4c5366]">
          <AlertCircle size={19} className="mt-0.5 shrink-0" /> {error}
        </p>
      )}

      <section className="overflow-hidden rounded-[28px] border border-[#e0e3ea] bg-[linear-gradient(145deg,#fff,#fafbfc)] shadow-[0_14px_30px_rgba(37,40,58,.09),0_1px_0_rgba(255,255,255,.95)_inset]">
        <div className="flex flex-wrap items-center justify-between gap-4 border-b border-[#edf0f4] px-6 py-5 sm:px-7">
          <div>
            <h2 className="text-[20px] font-bold">Registered datasets</h2>
            <p className="mt-1 text-[14px] font-semibold text-[#9299aa]">
              {datasets.length} source{datasets.length === 1 ? '' : 's'} · local paths stay in place; Hub revisions are pinned and cached.
            </p>
          </div>
          <label className="flex h-11 min-w-56 items-center gap-2 rounded-full border border-[#e5e8ef] bg-[#f7f8fa] px-4 text-[#9299aa]">
            <Search size={17} />
            <input
              aria-label="Search datasets"
              className="min-w-0 flex-1 bg-transparent text-[14px] font-semibold text-[#25283a] outline-none placeholder:text-[#9299aa]"
              placeholder="Search name or case"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
          </label>
        </div>

        <div className="space-y-4 p-5 sm:p-7">
          {loading && <p className="py-8 text-center text-[15px] text-[#9299aa]">Loading registered datasets…</p>}
          {!loading && filteredDatasets.length === 0 && (
            <div className="rounded-[22px] border border-dashed border-[#d9dde6] px-6 py-12 text-center">
              <Database size={28} className="mx-auto text-[#9299aa]" />
              <h3 className="mt-3 text-[17px] font-bold">{datasets.length ? 'No matching datasets' : 'No datasets registered yet'}</h3>
              <p className="mx-auto mt-2 max-w-lg text-[14px] leading-6 text-[#9299aa]">
                Add an image folder, manifest, or Hugging Face dataset to validate labels and prepare an experiment configuration.
              </p>
              {!datasets.length && (
                <button
                  type="button"
                  className="mt-5 h-10 rounded-full bg-[#25283a] px-5 text-[14px] font-bold text-white"
                  onClick={() => setDialogOpen(true)}
                >
                  Register first dataset
                </button>
              )}
            </div>
          )}
          {filteredDatasets.map((dataset) => (
            <DatasetCard
              key={dataset.id}
              dataset={dataset}
              refreshing={refreshing.includes(dataset.id)}
              onRefresh={() => void handleRefresh(dataset)}
            />
          ))}
        </div>
      </section>

      {dialogOpen && (
        <div className="fixed inset-0 z-50 grid place-items-center overflow-y-auto bg-[#25283a]/35 p-4" onMouseDown={(event) => {
          if (event.target === event.currentTarget && !saving) setDialogOpen(false)
        }}>
          <form role="dialog" aria-modal="true" aria-labelledby="register-dataset-title" onSubmit={handleRegister} className="my-auto w-full max-w-[620px] rounded-[24px] border border-[#dfe3ea] bg-white p-6 shadow-[0_24px_70px_rgba(34,39,56,.2)] sm:p-7">
            <div className="mb-6 flex items-start justify-between gap-4">
              <div>
                <p className="text-[13px] font-bold uppercase tracking-[.14em] text-[#9299aa]">Dataset source</p>
                <h2 id="register-dataset-title" className="mt-1 text-[22px] font-bold">Register a dataset</h2>
                <p className="mt-2 text-[14px] leading-6 text-[#697187]">Validation reads the source and records its labels, splits, and fingerprint.</p>
              </div>
              <button type="button" title="Close" onClick={() => setDialogOpen(false)} disabled={saving} className="grid size-9 shrink-0 place-items-center rounded-full text-[#9299aa] hover:bg-[#f3f5f7] disabled:opacity-50"><X size={18} /></button>
            </div>

            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Dataset name">
                <input required value={name} onChange={(event) => setName(event.target.value)} placeholder="e.g. DFUC 2021" className={inputClass} />
              </Field>
              <Field label="Case / task">
                <input required value={caseName} onChange={(event) => setCaseName(event.target.value)} placeholder="e.g. wound-triage" className={inputClass} />
              </Field>
              <Field label="Source type">
                <select value={sourceType} onChange={(event) => {
                  const nextSource = event.target.value as DatasetSourceType
                  setSourceType(nextSource)
                  setSourceUri('')
                }} className={inputClass}>
                  {sourceTypes.map((source) => <option key={source.value} value={source.value}>{source.label}</option>)}
                </select>
              </Field>
              {sourceType === DatasetSourceType.HuggingFace && (
                <Field label="Revision">
                  <input value={revision} onChange={(event) => setRevision(event.target.value)} placeholder="main" className={inputClass} />
                </Field>
              )}
              <Field label={sourceType === DatasetSourceType.HuggingFace ? 'Repository ID' : sourceType === DatasetSourceType.ImageManifest ? 'Manifest path' : 'Image folder path'} wide>
                <div className="flex gap-2">
                  <input
                    required
                    value={sourceUri}
                    onChange={(event) => setSourceUri(event.target.value)}
                    placeholder={sourceType === DatasetSourceType.HuggingFace ? 'organization/dataset' : 'Select a local source'}
                    className={`${inputClass} min-w-0 flex-1`}
                  />
                  {pathSource && (
                    <button type="button" title="Browse" onClick={() => void chooseSource()} className="grid h-11 w-12 shrink-0 place-items-center rounded-xl border border-[#dfe3ea] text-[#697187] hover:bg-[#f7f8fa]">
                      <FolderOpen size={18} />
                    </button>
                  )}
                </div>
              </Field>
              {sourceType !== DatasetSourceType.LocalImageFolder && (
                <>
                  <Field label="Image column">
                    <input value={imageColumn} onChange={(event) => setImageColumn(event.target.value)} className={inputClass} />
                  </Field>
                  <Field label="Label column">
                    <input value={labelColumn} onChange={(event) => setLabelColumn(event.target.value)} className={inputClass} />
                  </Field>
                  <Field label="Split column (optional)">
                    <input value={splitColumn} onChange={(event) => setSplitColumn(event.target.value)} placeholder="split" className={inputClass} />
                  </Field>
                </>
              )}
              {sourceType === DatasetSourceType.HuggingFace && (
                <Field label="Configuration (optional)">
                  <input value={subset} onChange={(event) => setSubset(event.target.value)} placeholder="default" className={inputClass} />
                </Field>
              )}
            </div>
            {error && <p role="alert" className="mt-4 rounded-xl border border-[#e0e3ea] bg-[#f7f8fa] px-4 py-3 text-[14px] font-semibold text-[#4c5366]">{error}</p>}
            <div className="mt-7 flex flex-wrap items-center justify-between gap-3 border-t border-[#edf0f4] pt-5">
              <span className="text-[13px] text-[#9299aa]">{selectedSource} · validation starts after registration</span>
              <div className="flex gap-2">
                <button type="button" onClick={() => setDialogOpen(false)} disabled={saving} className="h-10 rounded-full px-4 text-[14px] font-bold text-[#697187]">Cancel</button>
                <button type="submit" disabled={saving} className="flex h-10 items-center gap-2 rounded-full bg-[#25283a] px-5 text-[14px] font-bold text-white disabled:opacity-60">
                  <Plus size={16} /> {saving ? 'Registering…' : 'Register'}
                </button>
              </div>
            </div>
          </form>
        </div>
      )}
    </>
  )
}

function DatasetCard({ dataset, refreshing, onRefresh }: {
  dataset: DatasetRecord
  refreshing: boolean
  onRefresh: () => void
}) {
  const validationRunning = dataset.versions?.some((version) => version.validation_state === 'validating') ?? false
  return (
    <article className="rounded-[22px] border border-[#e5e8ef] bg-white p-5 sm:p-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="flex min-w-0 items-start gap-3">
          <div className="grid size-11 shrink-0 place-items-center rounded-[14px] bg-[#f1f3f6] text-[#25283a]"><Database size={20} /></div>
          <div className="min-w-0">
            <h3 className="break-words text-[18px] font-bold">{dataset.name}</h3>
            <p className="mt-1 break-all text-[13px] text-[#9299aa]">{dataset.source_uri}</p>
            <div className="mt-3 flex flex-wrap gap-2">
              <span className="rounded-full bg-[#f1f3f6] px-3 py-1 text-[12px] font-bold text-[#697187]">{dataset.case_name}</span>
              <span className="rounded-full bg-[#f1f3f6] px-3 py-1 text-[12px] font-bold text-[#697187]">
                {sourceTypes.find((source) => source.value === dataset.source_type)?.label ?? dataset.source_type}
              </span>
            </div>
          </div>
        </div>
        <button type="button" onClick={onRefresh} disabled={refreshing || validationRunning} className="flex h-9 shrink-0 items-center gap-2 rounded-full border border-[#dfe3ea] px-3 text-[13px] font-bold text-[#697187] disabled:opacity-50">
          <RotateCw size={14} className={refreshing || validationRunning ? 'animate-spin' : ''} /> {refreshing ? 'Checking…' : validationRunning ? 'Validation running' : 'Validate new version'}
        </button>
      </div>
      <div className="mt-5 space-y-3">
        {dataset.versions?.map((version) => {
          const labels = version.metadata.labels ?? []
          const splits = version.metadata.splits ?? []
          return (
          <div key={version.id} className="rounded-[16px] border border-[#edf0f4] bg-[#fafbfc] p-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <span className="text-[15px] font-bold">{version.label}</span>
                <StatusBadge status={version.validation_state} />
              </div>
              <span className="text-[12px] text-[#9299aa]">
                {version.validation_state === 'ready'
                  ? `Revision ${version.source_revision || 'local'}`
                  : version.validation_state === 'validating' ? 'Inspection running' : 'Validation needs attention'}
              </span>
            </div>
            {version.validation_state === 'ready' && (
              <div className="mt-3 grid gap-3 text-[13px] sm:grid-cols-3">
                <div><span className="text-[#9299aa]">Records</span><strong className="ml-2">{version.metadata.record_count.toLocaleString()}</strong></div>
                <div><span className="text-[#9299aa]">Labels</span><strong className="ml-2">{labels.length}</strong></div>
                <div><span className="text-[#9299aa]">Splits</span><strong className="ml-2">{splits.length ? splits.map((split) => split.name).join(', ') : 'Not defined'}</strong></div>
                <div className="flex flex-wrap gap-1.5 sm:col-span-3">
                  {labels.map((label) => (
                    <span key={label.name} className="rounded-full border border-[#e5e8ef] bg-white px-2.5 py-1 text-[12px] text-[#697187]">
                      {label.name} · {label.count.toLocaleString()}
                    </span>
                  ))}
                </div>
                <p className="break-all text-[11px] text-[#a2a8b5] sm:col-span-3">Fingerprint: {version.fingerprint}</p>
              </div>
            )}
            {version.validation_error && (
              <p className="mt-3 flex items-start gap-2 text-[13px] font-medium text-[#697187]">
                <AlertCircle size={15} className="mt-0.5 shrink-0" /> {version.validation_error}
              </p>
            )}
          </div>
          )
        })}
      </div>
    </article>
  )
}

function StatusBadge({ status }: { status: string }) {
  const ready = status === 'ready'
  return (
    <span className="inline-flex items-center gap-1 rounded-full bg-[#f1f3f6] px-2.5 py-1 text-[11px] font-bold uppercase tracking-wide text-[#697187]">
      {ready ? <Check size={12} /> : status === 'failed' ? <AlertCircle size={12} /> : <RotateCw size={12} className="animate-spin" />}
      {status}
    </span>
  )
}

function Field({ label, wide, children }: { label: string; wide?: boolean; children: React.ReactNode }) {
  return <label className={`block text-[13px] font-bold text-[#4c5366] ${wide ? 'sm:col-span-2' : ''}`}>{label}{children}</label>
}

const inputClass = 'mt-2 h-11 w-full rounded-xl border border-[#dfe3ea] bg-white px-3 text-[14px] font-medium text-[#25283a] outline-none focus:border-[#9299aa]'
