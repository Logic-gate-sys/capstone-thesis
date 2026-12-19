import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react'
import { ArrowRight, Check, FlaskConical, Play, Plus, SlidersHorizontal, X } from 'lucide-react'
import { CreateExperiment, ListExperiments, ListRuns, PrepareDataset, RunBaseline } from '../../bindings/app/internal/services/experimentservice'
import { ListDatasets } from '../../bindings/app/internal/services/datasetservice'
import type { DatasetRecord, ExperimentConfig, ExperimentRecord, ExperimentRun } from '../../bindings/app/internal/store/models'
import { ExperimentRow } from '../components/ExperimentRow'
import { PageIntro } from '../components/PageIntro'
import { useAppDispatch, useAppSelector } from '../hooks'
import { setNewExperimentOpen, setView } from '../redux_store/store'

export function ExperimentsPage() {
  const dispatch = useAppDispatch()
  const createOpen = useAppSelector((state) => state.ui.newExperimentOpen)
  const [datasets, setDatasets] = useState<DatasetRecord[]>([])
  const [experiments, setExperiments] = useState<ExperimentRecord[]>([])
  const [runsByExperiment, setRunsByExperiment] = useState<Record<string, ExperimentRun[]>>({})
  const [preparingID, setPreparingID] = useState<string | null>(null)
  const [baselineTarget, setBaselineTarget] = useState<{ experimentID: string; preparedRunID: string } | null>(null)
  const [baselineEndpoint, setBaselineEndpoint] = useState('http://127.0.0.1:8082/v1')
  const [baselineModel, setBaselineModel] = useState('')
  const [baselineStarting, setBaselineStarting] = useState(false)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [name, setName] = useState('')
  const [caseName, setCaseName] = useState('')
  const [versionID, setVersionID] = useState('')
  const [splitPolicy, setSplitPolicy] = useState('stratified')
  const [trainRatio, setTrainRatio] = useState(0.7)
  const [validationRatio, setValidationRatio] = useState(0.15)
  const [testRatio, setTestRatio] = useState(0.15)
  const [seed, setSeed] = useState(42)
  const [labelMapping, setLabelMapping] = useState<Record<string, string>>({})
  const [resizeWidth, setResizeWidth] = useState(224)
  const [resizeHeight, setResizeHeight] = useState(224)
  const [normalizeImages, setNormalizeImages] = useState(true)

  const refresh = useCallback(async () => {
    try {
      const [datasetResponse, experimentResponse] = await Promise.all([ListDatasets(), ListExperiments()])
      const savedExperiments = experimentResponse ?? []
      const runResponses = await Promise.all(savedExperiments.map((experiment) => ListRuns(experiment.id)))
      setDatasets(datasetResponse ?? [])
      setExperiments(savedExperiments)
      setRunsByExperiment(Object.fromEntries(savedExperiments.map((experiment, index) => [experiment.id, runResponses[index] ?? []])))
      setError(null)
    } catch (reason) {
      setError(`Could not load experiment data: ${reason instanceof Error ? reason.message : String(reason)}`)
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => { void refresh() }, [refresh])

  const hasActiveRuns = Object.values(runsByExperiment).some((runs) =>
    (runs ?? []).some((run) => run.status === 'queued' || run.status === 'running'),
  )

  const runSummary = useMemo(() => {
    const runs = Object.values(runsByExperiment).flat()
    return {
      total: runs.length,
      active: runs.filter((run) => run.status === 'queued' || run.status === 'running').length,
      completed: runs.filter((run) => run.status === 'succeeded').length,
      failed: runs.filter((run) => run.status === 'failed').length,
    }
  }, [runsByExperiment])

  useEffect(() => {
    if (!hasActiveRuns) return
    const interval = window.setInterval(() => { void refresh() }, 1500)
    return () => window.clearInterval(interval)
  }, [hasActiveRuns, refresh])

  const readyVersions = useMemo(
    () => datasets.flatMap((dataset) => (dataset.versions ?? [])
      .filter((version) => version.validation_state === 'ready')
      .map((version) => ({ dataset, version }))),
    [datasets],
  )
  const cases = useMemo(
    () => [...new Set(readyVersions.map(({ dataset }) => dataset.case_name))].sort(),
    [readyVersions],
  )
  const caseVersions = readyVersions.filter(({ dataset }) => dataset.case_name === caseName)
  const selected = caseVersions.find(({ version }) => version.id === versionID) ?? caseVersions[0]
  const nativeSplitsAvailable = Boolean(selected?.version.metadata.splits?.length)

  useEffect(() => {
    if (!createOpen) return
    setName('')
    setError(null)
  }, [createOpen])

  useEffect(() => {
    if (createOpen && cases.length && !cases.includes(caseName)) {
      setCaseName(cases[0])
    }
  }, [createOpen, cases, caseName])

  useEffect(() => {
    if (!selected) {
      setLabelMapping({})
      return
    }
    setLabelMapping(Object.fromEntries(
      (selected.version.metadata.labels ?? []).map((label) => [label.name, label.name]),
    ))
    setSplitPolicy(selected.version.metadata.splits?.length ? 'native' : 'stratified')
  }, [selected?.version.id])

  const openCreate = () => {
    setError(null)
    dispatch(setNewExperimentOpen(true))
  }

  const handlePrepareDataset = async (experimentID: string) => {
    setPreparingID(experimentID)
    setError(null)
    try {
      await PrepareDataset(experimentID)
      await refresh()
    } catch (reason) {
      setError(`Could not prepare dataset: ${reason instanceof Error ? reason.message : String(reason)}`)
    } finally {
      setPreparingID(null)
    }
  }

  const handleRunBaseline = async (event: FormEvent) => {
    event.preventDefault()
    if (!baselineTarget) return
    setBaselineStarting(true)
    setError(null)
    try {
      await RunBaseline(
        baselineTarget.experimentID,
        baselineTarget.preparedRunID,
        baselineEndpoint.trim(),
        baselineModel.trim(),
      )
      setBaselineTarget(null)
      setBaselineModel('')
      await refresh()
    } catch (reason) {
      setError(`Could not start baseline inference: ${reason instanceof Error ? reason.message : String(reason)}`)
    } finally {
      setBaselineStarting(false)
    }
  }

  const handleCreate = async (event: FormEvent) => {
    event.preventDefault()
    if (!selected) {
      setError('Choose a validated dataset version before saving this configuration.')
      return
    }
    setSaving(true)
    setError(null)
    const config: ExperimentConfig = {
      split_policy: splitPolicy,
      train_ratio: trainRatio,
      validation_ratio: validationRatio,
      test_ratio: testRatio,
      seed,
      label_mapping: labelMapping,
      resize_width: resizeWidth,
      resize_height: resizeHeight,
      normalize_images: normalizeImages,
    }
    try {
      await CreateExperiment({
        name: name.trim(),
        case_name: caseName,
        dataset_version_id: selected.version.id,
        config,
      })
      await refresh()
      dispatch(setNewExperimentOpen(false))
    } catch (reason) {
      setError(`Could not save experiment configuration: ${reason instanceof Error ? reason.message : String(reason)}`)
    } finally {
      setSaving(false)
    }
  }

  return (
    <>
      <PageIntro
        eyebrow="EXPERIMENTS"
        title="Experiments"
        description="Save reproducible dataset, split, label, and preprocessing settings for later runs."
        action={
          <button type="button" onClick={openCreate} className="flex h-12 items-center gap-2 rounded-full bg-[#25283a] px-5 text-[16px] font-bold text-white shadow-[0_8px_18px_rgba(37,40,58,.18)]">
            <Plus size={18} /> New experiment
          </button>
        }
      />

      {error && !createOpen && !baselineTarget && <p role="alert" className="mb-5 rounded-[18px] border border-[#e0e3ea] bg-white px-5 py-4 text-[14px] font-semibold text-[#4c5366]">{error}</p>}

      <div className="mb-5 grid grid-cols-2 gap-3 xl:grid-cols-4">
        <RunSummaryCard label="Configurations" value={experiments.length} detail="Saved experiment designs" accent="slate" />
        <RunSummaryCard label="Dataset runs" value={runSummary.total} detail="Preparation + inference" accent="blue" />
        <RunSummaryCard label="In progress" value={runSummary.active} detail="Currently processing" accent="amber" />
        <RunSummaryCard label="Completed" value={runSummary.completed} detail={runSummary.failed ? `${runSummary.failed} failed` : "Successful executions"} accent="violet" />
      </div>

      <div className="grid grid-cols-1 gap-5 xl:grid-cols-[minmax(0,1.7fr)_minmax(280px,.8fr)]">
        <section className="rounded-[28px] border border-[#e0e3ea] bg-[linear-gradient(145deg,#fff,#fafbfc)] p-6 shadow-[0_14px_30px_rgba(37,40,58,.09),0_1px_0_rgba(255,255,255,.95)_inset] sm:p-7">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#edf0f4] pb-5">
            <div>
              <h2 className="text-[20px] font-bold">Saved configurations</h2>
              <p className="mt-1 text-[14px] font-semibold text-[#9299aa]">Dataset preparation and zero-shot baseline predictions are available; training and evaluation remain in development.</p>
            </div>
            <span className="flex items-center gap-2 rounded-full bg-[#f1f3f6] px-3 py-2 text-[13px] font-bold text-[#697187]"><SlidersHorizontal size={15} /> {experiments.length} saved</span>
          </div>
          {loading && <p className="py-8 text-center text-[14px] text-[#9299aa]">Loading saved configurations…</p>}
          {!loading && experiments.length === 0 && (
            <div className="py-12 text-center">
              <FlaskConical size={28} className="mx-auto text-[#9299aa]" />
              <h3 className="mt-3 text-[17px] font-bold">No saved experiment configurations</h3>
              <p className="mx-auto mt-2 max-w-md text-[14px] leading-6 text-[#9299aa]">
                Validate a dataset first, then save its case, splits, label mapping, and preprocessing settings here.
              </p>
              <button type="button" onClick={() => dispatch(setView('datasets'))} className="mt-5 h-10 rounded-full border border-[#dfe3ea] px-5 text-[14px] font-bold">Open dataset registry</button>
            </div>
          )}
          {experiments.map((experiment) => (
            <div key={experiment.id} className="border-b border-[#edf0f4] py-4 last:border-0">
              <ExperimentRow
                name={experiment.name}
                model={`${experiment.dataset_name} · ${experiment.version_label}`}
                status="Configuration saved"
                metric={experiment.config.split_policy === 'native' ? 'Native splits' : 'Stratified split'}
                tone="neutral"
              />
              <div className="ml-12 mt-1 flex flex-wrap gap-x-4 gap-y-1 text-[13px] text-[#9299aa]">
                <span>Case: {experiment.case_name}</span>
                <span>Seed: {experiment.config.seed}</span>
                <span>{experiment.config.resize_width} × {experiment.config.resize_height}px</span>
              </div>
              <div className="ml-12 mt-4">
                <button
                  type="button"
                  onClick={() => void handlePrepareDataset(experiment.id)}
                  disabled={preparingID === experiment.id || (runsByExperiment[experiment.id] ?? []).some((run) => run.status === 'queued' || run.status === 'running')}
                  className="inline-flex h-9 items-center gap-2 rounded-full border border-[#dfe3ea] px-4 text-[13px] font-bold text-[#4c5366] transition hover:bg-[#f6f7f9] disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <Play size={14} /> {preparingID === experiment.id ? 'Starting…' : 'Prepare dataset'}
                </button>
                {(runsByExperiment[experiment.id] ?? []).map((run) => (
                  <div key={run.id} className="mt-3 rounded-2xl bg-[#f7f8fa] px-4 py-3">
                    <div className="flex flex-wrap items-center justify-between gap-2 text-[13px]">
                      <span className="font-bold capitalize text-[#4c5366]">{run.status} · {run.phase}</span>
                      <span className="tabular-nums text-[#9299aa]">{Math.round(run.progress * 100)}%</span>
                    </div>
                    <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-[#e7eaf0]">
                      <div className="h-full rounded-full bg-[#68758a] transition-all" style={{ width: `${Math.max(0, Math.min(100, run.progress * 100))}%` }} />
                    </div>
                    {run.message && <p className="mt-2 text-[12px] leading-5 text-[#697187]">{run.message}</p>}
                    {run.error && <p role="alert" className="mt-2 text-[12px] leading-5 text-[#9a5149]">{run.error}</p>}
                    {run.status === 'succeeded' && (run.artifacts ?? []).some((artifact) => artifact.kind === 'dataset_manifest') && (
                      <div className="mt-3 border-t border-[#e7eaf0] pt-3">
                        <button
                          type="button"
                          onClick={() => { setBaselineTarget({ experimentID: experiment.id, preparedRunID: run.id }); setError(null) }}
                          disabled={(runsByExperiment[experiment.id] ?? []).some((candidate) => candidate.status === 'queued' || candidate.status === 'running')}
                          className="inline-flex h-9 items-center gap-2 rounded-full bg-[#5367d8] px-4 text-[12px] font-bold text-white shadow-[0_5px_12px_rgba(83,103,216,.16)] transition hover:bg-[#465ac8] disabled:cursor-not-allowed disabled:opacity-45"
                        >
                          <Play size={13} /> Run baseline on test split
                        </button>
                      </div>
                    )}
                    {(run.artifacts ?? []).length > 0 && (
                      <div className="mt-3 space-y-2 border-t border-[#e7eaf0] pt-3">
                        <p className="text-[11px] font-bold uppercase tracking-wide text-[#9299aa]">Generated artifacts</p>
                        {(run.artifacts ?? []).map((artifact) => (
                          <div key={artifact.id} className="flex flex-wrap items-center justify-between gap-2 text-[12px]">
                            <span className="font-semibold text-[#4c5366]">{artifact.kind} · {artifact.record_count.toLocaleString()} records</span>
                            <span className="font-mono text-[#9299aa]">SHA-256 {artifact.checksum.slice(0, 12)}…</span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </div>
          ))}
        </section>

        <section className="rounded-[28px] border border-[#e0e3ea] bg-[linear-gradient(145deg,#fff,#fafbfc)] p-6 shadow-[0_14px_30px_rgba(37,40,58,.09),0_1px_0_rgba(255,255,255,.95)_inset] sm:p-7">
          <span className="rounded-full bg-[#f1f3f6] px-3 py-1.5 text-[12px] font-bold tracking-wide text-[#697187]">CONFIGURATION MILESTONE</span>
          <h2 className="mt-5 text-[20px] font-bold">Reproducible inputs first</h2>
          <p className="mt-2 text-[14px] leading-6 text-[#9299aa]">
            Each saved configuration points to one validated dataset version. Local changes can be registered as a new version without changing existing experiment inputs.
          </p>
          <div className="mt-6 space-y-4">
            <InfoRow title="Dataset provenance" description="Source revision and fingerprint are stored with each version." />
            <InfoRow title="Split policy" description="Keep native splits or save deterministic stratified ratios and a seed." />
            <InfoRow title="Preprocessing" description="Record source-label mapping and image dimensions; the active runtime applies its own vision preprocessing." />
          </div>
          <button type="button" onClick={openCreate} className="mt-7 flex h-11 w-full items-center justify-center gap-2 rounded-full bg-[#25283a] text-[14px] font-bold text-white">
            Create dataset configuration <ArrowRight size={17} />
          </button>
        </section>
      </div>

      {baselineTarget && (
        <div className="fixed inset-0 z-[55] grid place-items-center overflow-y-auto bg-[#20263a]/45 p-4 backdrop-blur-[3px]">
          <form role="dialog" aria-modal="true" aria-labelledby="baseline-title" onSubmit={handleRunBaseline} className="my-auto w-full max-w-[540px] rounded-[26px] border border-[#e5e8ef] bg-white p-6 shadow-[0_28px_80px_rgba(32,38,58,.24)] sm:p-7">
            <div className="flex items-start justify-between gap-4">
              <div>
                <p className="text-[11px] font-bold uppercase tracking-[.16em] text-[#7180d8]">Baseline inference</p>
                <h2 id="baseline-title" className="mt-2 text-[22px] font-bold tracking-[-.035em] text-[#25283a]">Connect llama.cpp runtime</h2>
                <p className="mt-2 text-[13px] leading-6 text-[#7c8498]">Run zero-shot predictions against the prepared test split. No training or evaluation metrics are produced in this stage.</p>
              </div>
              <button type="button" title="Close" onClick={() => setBaselineTarget(null)} disabled={baselineStarting} className="grid size-9 shrink-0 place-items-center rounded-full text-[#9299aa] hover:bg-[#f3f5f7] disabled:opacity-50"><X size={18} /></button>
            </div>
            <div className="mt-6 space-y-4">
              <Field label="OpenAI-compatible API base URL">
                <input required type="url" value={baselineEndpoint} onChange={(event) => setBaselineEndpoint(event.target.value)} placeholder="http://127.0.0.1:8082/v1" className={inputClass} />
              </Field>
              <Field label="Model ID (optional)">
                <input value={baselineModel} onChange={(event) => setBaselineModel(event.target.value)} placeholder="Leave blank to use the first model exposed by /v1/models" className={inputClass} />
              </Field>
            </div>
            <div className="mt-5 rounded-[16px] border border-[#e8ebf7] bg-[#f6f7ff] px-4 py-3">
              <p className="text-[12px] font-semibold leading-5 text-[#59658e]">Images are sent to the endpoint above. Use a trusted local llama.cpp server when working with private research data. Saved resize/normalization settings are not enforced by this runner; llama.cpp applies the loaded model's vision preprocessing. Reported confidence is model-generated and is not calibrated.</p>
            </div>
            {error && <p role="alert" className="mt-4 rounded-xl border border-[#e5e8ef] bg-[#f7f8fb] px-4 py-3 text-[13px] font-semibold text-[#697187]">{error}</p>}
            <div className="mt-6 flex justify-end gap-2 border-t border-[#edf0f4] pt-5">
              <button type="button" onClick={() => setBaselineTarget(null)} disabled={baselineStarting} className="h-10 rounded-full px-4 text-[13px] font-bold text-[#697187]">Cancel</button>
              <button type="submit" disabled={baselineStarting || !baselineEndpoint.trim()} className="flex h-10 items-center gap-2 rounded-full bg-[#5367d8] px-5 text-[13px] font-bold text-white shadow-[0_6px_14px_rgba(83,103,216,.18)] disabled:opacity-60">
                <Play size={14} /> {baselineStarting ? 'Starting…' : 'Start baseline'}
              </button>
            </div>
          </form>
        </div>
      )}

      {createOpen && (
        <div className="fixed inset-0 z-50 grid place-items-center overflow-y-auto bg-[#25283a]/35 p-4" onMouseDown={(event) => {
          if (event.target === event.currentTarget && !saving) dispatch(setNewExperimentOpen(false))
        }}>
          <form role="dialog" aria-modal="true" aria-labelledby="create-experiment-title" onSubmit={handleCreate} className="my-auto w-full max-w-[700px] rounded-[24px] border border-[#dfe3ea] bg-white p-6 shadow-[0_24px_70px_rgba(34,39,56,.2)] sm:p-7">
            <div className="mb-6 flex items-start justify-between gap-4">
              <div>
                <p className="text-[13px] font-bold uppercase tracking-[.14em] text-[#9299aa]">Experiment setup</p>
                <h2 id="create-experiment-title" className="mt-1 text-[22px] font-bold">Save dataset configuration</h2>
                <p className="mt-2 text-[14px] leading-6 text-[#697187]">This saves settings only; it does not start training or evaluation.</p>
              </div>
              <button type="button" title="Close" onClick={() => dispatch(setNewExperimentOpen(false))} disabled={saving} className="grid size-9 shrink-0 place-items-center rounded-full text-[#9299aa] hover:bg-[#f3f5f7] disabled:opacity-50"><X size={18} /></button>
            </div>

            {cases.length === 0 ? (
              <div className="rounded-[18px] border border-[#e5e8ef] bg-[#fafbfc] px-5 py-8 text-center">
                <p className="text-[15px] font-bold">No validated dataset versions are available.</p>
                <p className="mt-2 text-[14px] text-[#9299aa]">Register and validate a dataset before creating an experiment configuration.</p>
                <button type="button" onClick={() => { dispatch(setNewExperimentOpen(false)); dispatch(setView('datasets')) }} className="mt-4 h-10 rounded-full bg-[#25283a] px-5 text-[14px] font-bold text-white">Open dataset registry</button>
              </div>
            ) : (
              <>
                <div className="grid gap-4 sm:grid-cols-2">
                  <Field label="Configuration name">
                    <input required value={name} onChange={(event) => setName(event.target.value)} placeholder="e.g. DFUC stratified baseline" className={inputClass} />
                  </Field>
                  <Field label="Case / task">
                    <select required value={caseName} onChange={(event) => {
                      setCaseName(event.target.value)
                    }} className={inputClass}>
                      {cases.map((value) => <option key={value} value={value}>{value}</option>)}
                    </select>
                  </Field>
                  <Field label="Validated dataset version" wide>
                    <select required value={selected?.version.id ?? ''} onChange={(event) => setVersionID(event.target.value)} className={inputClass}>
                      {caseVersions.map(({ dataset, version }) => (
                        <option key={version.id} value={version.id}>{dataset.name} · {version.label} · {version.metadata.record_count.toLocaleString()} records</option>
                      ))}
                    </select>
                  </Field>
                  <Field label="Split policy">
                    <select value={splitPolicy} onChange={(event) => setSplitPolicy(event.target.value)} className={inputClass}>
                      {nativeSplitsAvailable && <option value="native">Use native splits</option>}
                      <option value="stratified">Deterministic stratified</option>
                    </select>
                  </Field>
                  <Field label="Seed">
                    <input type="number" min="0" value={seed} onChange={(event) => setSeed(Number(event.target.value))} className={inputClass} />
                  </Field>
                </div>

                {splitPolicy === 'stratified' && (
                  <div className="mt-5 rounded-[18px] border border-[#edf0f4] bg-[#fafbfc] p-4">
                    <p className="mb-3 text-[13px] font-bold text-[#4c5366]">Split ratios · total must equal 100%</p>
                    <div className="grid grid-cols-3 gap-3">
                      <RatioField label="Train" value={trainRatio} onChange={setTrainRatio} />
                      <RatioField label="Validation" value={validationRatio} onChange={setValidationRatio} />
                      <RatioField label="Test" value={testRatio} onChange={setTestRatio} />
                    </div>
                  </div>
                )}

                <div className="mt-5">
                  <p className="mb-3 text-[13px] font-bold text-[#4c5366]">Map source labels to case labels</p>
                  <div className="grid gap-3 sm:grid-cols-2">
                    {(selected?.version.metadata.labels ?? []).map((label) => (
                      <Field key={label.name} label={`${label.name} · ${label.count.toLocaleString()} records`}>
                        <input
                          required
                          value={labelMapping[label.name] ?? ''}
                          onChange={(event) => setLabelMapping((current) => ({ ...current, [label.name]: event.target.value }))}
                          className={inputClass}
                        />
                      </Field>
                    ))}
                  </div>
                </div>

                <div className="mt-5 grid gap-4 sm:grid-cols-[1fr_1fr_auto] sm:items-end">
                  <Field label="Resize width">
                    <input type="number" min="16" max="4096" value={resizeWidth} onChange={(event) => setResizeWidth(Number(event.target.value))} className={inputClass} />
                  </Field>
                  <Field label="Resize height">
                    <input type="number" min="16" max="4096" value={resizeHeight} onChange={(event) => setResizeHeight(Number(event.target.value))} className={inputClass} />
                  </Field>
                  <label className="flex h-11 items-center gap-2 text-[13px] font-bold text-[#4c5366]">
                    <input type="checkbox" checked={normalizeImages} onChange={(event) => setNormalizeImages(event.target.checked)} className="size-4 accent-[#25283a]" />
                    Normalize images
                  </label>
                </div>
              </>
            )}

            {error && <p role="alert" className="mt-4 rounded-xl border border-[#e0e3ea] bg-[#f7f8fa] px-4 py-3 text-[14px] font-semibold text-[#4c5366]">{error}</p>}
            <div className="mt-7 flex justify-end gap-2 border-t border-[#edf0f4] pt-5">
              <button type="button" onClick={() => dispatch(setNewExperimentOpen(false))} disabled={saving} className="h-10 rounded-full px-4 text-[14px] font-bold text-[#697187]">Cancel</button>
              {cases.length > 0 && <button type="submit" disabled={saving} className="flex h-10 items-center gap-2 rounded-full bg-[#25283a] px-5 text-[14px] font-bold text-white disabled:opacity-60"><Check size={16} /> {saving ? 'Saving…' : 'Save configuration'}</button>}
            </div>
          </form>
        </div>
      )}
    </>
  )
}

function RunSummaryCard({ label, value, detail, accent }: { label: string; value: number; detail: string; accent: 'slate' | 'blue' | 'amber' | 'violet' }) {
  const accents = {
    slate: 'bg-[#f0f2f6] text-[#596176]',
    blue: 'bg-[#edf1ff] text-[#5367d8]',
    amber: 'bg-[#fff5e7] text-[#a66a22]',
    violet: 'bg-[#f4efff] text-[#7654b5]',
  }
  return (
    <div className="rounded-[22px] border border-[#e5e8ef] bg-white p-4 shadow-[0_8px_24px_rgba(32,38,58,.035)] sm:p-5">
      <div className="flex items-center justify-between gap-2">
        <span className="text-[12px] font-bold uppercase tracking-[.11em] text-[#8b92a4]">{label}</span>
        <span className={`size-2 rounded-full ${accent === 'amber' ? 'bg-[#d99a42]' : accent === 'blue' ? 'bg-[#7183e7]' : accent === 'violet' ? 'bg-[#9a7bd1]' : 'bg-[#9ba3b4]'}`} />
      </div>
      <div className="mt-3 flex items-end justify-between gap-2">
        <strong className="text-[30px] font-bold leading-none tracking-[-.05em] text-[#25283a] tabular-nums">{value}</strong>
        <span className={`rounded-full px-2.5 py-1 text-[10px] font-bold ${accents[accent]}`}>{accent === 'amber' ? 'LIVE' : accent === 'violet' ? 'OUTPUT' : accent === 'blue' ? 'RUNS' : 'SETUP'}</span>
      </div>
      <p className="mt-2 text-[12px] font-medium text-[#9299aa]">{detail}</p>
    </div>
  )
}

function InfoRow({ title, description }: { title: string; description: string }) {
  return <div className="flex gap-3"><span className="mt-1 grid size-6 shrink-0 place-items-center rounded-full bg-[#f1f3f6] text-[#697187]"><Check size={14} /></span><div><strong className="text-[14px]">{title}</strong><p className="mt-1 text-[13px] leading-5 text-[#9299aa]">{description}</p></div></div>
}

function Field({ label, wide, children }: { label: string; wide?: boolean; children: React.ReactNode }) {
  return <label className={`block text-[13px] font-bold text-[#4c5366] ${wide ? 'sm:col-span-2' : ''}`}>{label}{children}</label>
}

function RatioField({ label, value, onChange }: { label: string; value: number; onChange: (value: number) => void }) {
  return <label className="block text-[12px] font-semibold text-[#697187]">{label}<input type="number" min="0" max="1" step="0.01" value={value} onChange={(event) => onChange(Number(event.target.value))} className={inputClass} /></label>
}

const inputClass = 'mt-2 h-11 w-full rounded-xl border border-[#dfe3ea] bg-white px-3 text-[14px] font-medium text-[#25283a] outline-none focus:border-[#9299aa]'
