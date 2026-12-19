import { useEffect, useState } from 'react'
import { Boxes, Database, FlaskConical, AlertTriangle, ArrowRight } from 'lucide-react'
import { ListDatasets } from '../../bindings/app/internal/services/datasetservice'
import { ListModels } from '../../bindings/app/internal/services/modelservice'
import { ListExperiments } from '../../bindings/app/internal/services/experimentservice'
import { useAppDispatch } from '../hooks'
import { setView } from '../redux_store/store'
import { PageIntro } from '../components/PageIntro'

type Counts = { datasets: number; validatedVersions: number; models: number; configurations: number }

export function OverviewPage() {
  const dispatch = useAppDispatch()
  const [counts, setCounts] = useState<Counts>({ datasets: 0, validatedVersions: 0, models: 0, configurations: 0 })
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let active = true
    Promise.all([ListDatasets(), ListModels(), ListExperiments()])
      .then(([datasets, models, experiments]) => {
        if (!active) return
        setCounts({
          datasets: datasets?.length ?? 0,
          validatedVersions: datasets?.reduce((total, dataset) => total + (dataset.versions ?? []).filter((version) => version.validation_state === 'ready').length, 0) ?? 0,
          models: models?.length ?? 0,
          configurations: experiments?.length ?? 0,
        })
        setError(null)
      })
      .catch((reason) => {
        if (active) setError(reason instanceof Error ? reason.message : String(reason))
      })
      .finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [])

  const stats = [
    { label: 'Datasets', value: counts.datasets, icon: Database, view: 'datasets' as const, detail: 'Registered sources' },
    { label: 'Validated versions', value: counts.validatedVersions, icon: Database, view: 'datasets' as const, detail: 'Ready for configuration' },
    { label: 'Downloaded models', value: counts.models, icon: Boxes, view: 'models' as const, detail: 'Stored in the registry' },
    { label: 'Experiment configs', value: counts.configurations, icon: FlaskConical, view: 'experiments' as const, detail: 'Saved inputs, not executed runs' },
  ]

  return (
    <>
      <PageIntro eyebrow="WORKSPACE" title="Project overview" description="A live summary of the models, datasets, and experiment configurations registered on this machine." />
      {error && <p role="alert" className="mb-5 rounded-2xl border border-[#eadfca] bg-[#fffaf0] px-4 py-3 text-sm text-[#725b2d]">Some workspace data could not be loaded: {error}</p>}
      <section className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {stats.map((item) => (
          <button key={item.label} type="button" onClick={() => dispatch(setView(item.view))} className="rounded-[24px] border border-[#e0e3ea] bg-white p-6 text-left shadow-[0_10px_24px_rgba(37,40,58,.05)] transition hover:-translate-y-0.5 hover:shadow-[0_14px_30px_rgba(37,40,58,.09)]">
            <div className="flex items-center justify-between"><span className="text-[13px] font-bold text-[#9299aa]">{item.label}</span><item.icon size={19} className="text-[#697187]" /></div>
            <p className="mt-5 text-[32px] font-black tabular-nums">{loading ? '—' : item.value}</p>
            <div className="mt-2 flex items-center justify-between gap-2"><span className="text-[13px] text-[#9299aa]">{item.detail}</span><ArrowRight size={16} className="text-[#9299aa]" /></div>
          </button>
        ))}
      </section>

      <section className="mt-6 rounded-[26px] border border-[#e0e3ea] bg-white p-6 sm:p-8">
        <div className="flex items-start gap-4">
          <div className="grid size-12 shrink-0 place-items-center rounded-2xl bg-[#f5f0e6] text-[#8b6c32]"><AlertTriangle size={21} /></div>
          <div>
            <h2 className="text-[19px] font-bold">Experiment execution is not available yet</h2>
            <p className="mt-2 max-w-3xl text-[14px] leading-6 text-[#697187]">You can register models and datasets and save experiment input configurations. The current worker does not yet run baseline inference, LoRA adaptation, GGUF conversion, Q4/Q8 quantization, evaluation, or hardware benchmarks. Those stages will appear here when they are implemented and backed by real job records.</p>
            <button type="button" onClick={() => dispatch(setView('docs'))} className="mt-5 rounded-full bg-[#25283a] px-5 py-2.5 text-[13px] font-bold text-white">Read the workbench guide</button>
          </div>
        </div>
      </section>
    </>
  )
}
