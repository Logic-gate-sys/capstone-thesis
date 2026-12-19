import { AlertCircle, BarChart3 } from 'lucide-react'
import { PageIntro } from '../components/PageIntro'

export function ResultsPage() {
  return (
    <>
      <PageIntro
        eyebrow="EVIDENCE"
        title="Results"
        description="Review metrics, predictions, model comparisons, and benchmark evidence from completed experiment runs."
      />
      <section className="rounded-[28px] border border-[#e0e3ea] bg-white p-8 shadow-[0_12px_28px_rgba(37,40,58,.06)]">
        <div className="mx-auto max-w-xl py-10 text-center">
          <div className="mx-auto grid size-14 place-items-center rounded-2xl bg-[#f1f3f6] text-[#697187]">
            <BarChart3 size={25} />
          </div>
          <h2 className="mt-5 text-[20px] font-bold">No experiment results yet</h2>
          <p className="mt-3 text-[14px] leading-6 text-[#697187]">
            The current workbench can save experiment configurations, but it does not yet execute baseline inference, adaptation, quantization, or evaluation. This page will display results only after those runs are implemented and persisted.
          </p>
          <p className="mt-5 inline-flex items-center gap-2 rounded-full bg-[#f7f8fa] px-4 py-2 text-[13px] font-semibold text-[#697187]">
            <AlertCircle size={15} /> No placeholder metrics are shown as research evidence.
          </p>
        </div>
      </section>
    </>
  )
}
