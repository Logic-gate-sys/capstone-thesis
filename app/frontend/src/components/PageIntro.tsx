import type { ReactNode } from 'react'

interface PageIntroProps {
  eyebrow: string
  title: string
  description: string
  action?: ReactNode
}

export function PageIntro({ eyebrow, title, description, action }: PageIntroProps) {
  return (
    <div className="mb-6 flex flex-col items-start justify-between gap-4 sm:flex-row">
      <div className="min-w-0 flex-1">
        <p className="text-[14px] font-bold uppercase tracking-[.14em] text-[#969dac]">{eyebrow}</p>
        <h1 className="mt-1 text-[26px] font-bold">{title}</h1>
        <p className="mt-1 text-[16px] font-medium text-[#9299aa]">{description}</p>
      </div>
      {action && <div className="shrink-0">{action}</div>}
    </div>
  )
}
