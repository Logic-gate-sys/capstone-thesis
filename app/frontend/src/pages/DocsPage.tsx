import { BookOpen, CheckCircle2, CircleAlert, Code2, Database, FlaskConical, Boxes } from 'lucide-react'
import { PageIntro } from '../components/PageIntro'

const steps = [
  { icon: Database, title: 'Register and validate a dataset', detail: 'Use Datasets to add an image folder, a CSV/JSON/JSONL manifest, or a Hugging Face dataset. Wait for validation to finish and check the recorded labels and splits.' },
  { icon: Boxes, title: 'Find and download a model', detail: 'Use Models to search Hugging Face Hub and download a repository revision. A downloaded checkpoint is not automatically a GGUF model and has not yet been evaluated.' },
  { icon: FlaskConical, title: 'Save an experiment configuration', detail: 'Choose a validated dataset version, split policy, seed, label mapping, and image dimensions. Saving stores inputs only; it does not start model inference.' },
  { icon: Database, title: 'Prepare the dataset', detail: 'For a local image folder or manifest, select Prepare dataset on the saved configuration. The workbench writes split JSONL files and a checksummed manifest, then records run progress and artifacts. Hugging Face preparation is not available yet.' },
]

export function DocsPage() {
  return (
    <>
      <PageIntro eyebrow="HELP CENTRE" title="Using the workbench" description="A practical guide to the features that are available today, with clear notes about what is still being built." />
      <div className="grid gap-5 xl:grid-cols-[minmax(0,1.5fr)_minmax(280px,.8fr)]">
        <section className="rounded-[26px] border border-[#e0e3ea] bg-white p-6 shadow-[0_12px_28px_rgba(37,40,58,.05)] sm:p-7">
          <h2 className="text-[19px] font-bold">Getting started</h2>
          <p className="mt-2 text-[14px] leading-6 text-[#697187]">The current workflow validates datasets, prepares local dataset splits, and records preparation runs. Model inference, adaptation, and evaluation are not yet available in the desktop app.</p>
          <div className="mt-6 space-y-6">
            {steps.map((step, index) => (
              <div key={step.title} className="flex gap-4">
                <div className="grid size-11 shrink-0 place-items-center rounded-2xl bg-[#f1f3f6] text-[#4c5366]"><step.icon size={20} /></div>
                <div>
                  <p className="text-[13px] font-bold uppercase tracking-wide text-[#9299aa]">Step {index + 1}</p>
                  <h3 className="mt-1 text-[16px] font-bold">{step.title}</h3>
                  <p className="mt-2 text-[14px] leading-6 text-[#697187]">{step.detail}</p>
                </div>
              </div>
            ))}
          </div>
        </section>
        <aside className="space-y-5">
          <section className="rounded-[26px] border border-[#e0e3ea] bg-white p-6">
            <div className="flex items-center gap-2"><CircleAlert size={18} /><h2 className="text-[17px] font-bold">What is not ready?</h2></div>
            <ul className="mt-4 space-y-3 text-[14px] leading-6 text-[#697187]">
              <li>• Baseline inference and model adaptation</li>
              <li>• GGUF conversion and Q4/Q8 quantization</li>
              <li>• Evaluation, hardware benchmarks, and reports</li>
            </ul>
            <p className="mt-4 text-[13px] leading-5 text-[#9299aa]">The Results page intentionally shows an empty state instead of example metrics.</p>
          </section>
          <section className="rounded-[26px] border border-[#e0e3ea] bg-white p-6">
            <div className="flex items-center gap-2"><BookOpen size={18} /><h2 className="text-[17px] font-bold">Research integrity</h2></div>
            <p className="mt-3 text-[14px] leading-6 text-[#697187]">Do not report placeholder values or smoke-test outputs as thesis results. Every future result must be traceable to its model, dataset version, configuration, runtime, hardware, and code revision.</p>
            <p className="mt-3 text-[13px] leading-5 text-[#9299aa]">This is a research prototype, not a medical device or clinical decision-support tool.</p>
          </section>
          <section className="rounded-[26px] border border-[#e0e3ea] bg-white p-6">
            <div className="flex items-center gap-2"><Code2 size={18} /><h2 className="text-[17px] font-bold">Developer documentation</h2></div>
            <p className="mt-3 text-[14px] leading-6 text-[#697187]">The repository's docs folder contains setup instructions, the feature capability matrix, and the Python worker protocol.</p>
            <p className="mt-2 text-[13px] text-[#9299aa]">docs/USER_GUIDE.md · docs/CAPABILITIES.md · docs/DEVELOPMENT.md · docs/WORKER_PROTOCOL.md</p>
          </section>
        </aside>
      </div>
    </>
  )
}
