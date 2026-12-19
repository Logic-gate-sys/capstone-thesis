import { useEffect, type CSSProperties, type ReactNode } from 'react'
import { Window } from '@wailsio/runtime'
import {BarChart3, Boxes, CircleHelp, Database, FlaskConical, LayoutDashboard, PanelLeftClose, PanelLeftOpen,
  Settings, X} from 'lucide-react'
import { appConfig, type View } from '../config'
import { useAppDispatch, useAppSelector } from '../hooks'
import { setMaximized, setSidebarResizing, setSidebarWidth, setView, toggleSidebar } from '../redux_store/store'

const icons = {
  overview: LayoutDashboard,
  models: Boxes,
  datasets: Database,
  experiments: FlaskConical,
  results: BarChart3,
  docs: CircleHelp,
}

export function LayoutShell({ children }: { children: ReactNode }) {
  const dispatch = useAppDispatch()
  const view = useAppSelector((state) => state.ui.view)
  const sidebarCollapsed = useAppSelector((state) => state.ui.sidebarCollapsed)
  const sidebarWidth = useAppSelector((state) => state.ui.sidebarWidth)
  const sidebarResizing = useAppSelector((state) => state.ui.sidebarResizing)
  const maximised = useAppSelector((state) => state.ui.maximised)

  const toggleMaximise = async () => {
    await Window.ToggleMaximise()
    dispatch(setMaximized(await Window.IsMaximised()))
  }

  useEffect(() => {
    if (!sidebarResizing) return
    const resize = (event: PointerEvent) => {
      dispatch(setSidebarWidth(Math.min(300, Math.max(160, event.clientX - 12))))
    }
    const stop = () => dispatch(setSidebarResizing(false))
    window.addEventListener('pointermove', resize)
    window.addEventListener('pointerup', stop)
    return () => {
      window.removeEventListener('pointermove', resize)
      window.removeEventListener('pointerup', stop)
    }
  }, [dispatch, sidebarResizing])

  const contentColumns = sidebarCollapsed ? '72px 1fr' : `${sidebarWidth}px 1fr`

  return (
    <div className="h-dvh w-full min-h-0 min-w-0 overflow-hidden bg-[#e9ecf2] p-[clamp(4px,0.45vw,8px)] text-[#20263a]">
      <div className="grid h-full w-full grid-rows-[44px_1fr] overflow-hidden rounded-[clamp(14px,1.2vw,22px)] border border-[#d9dde6] bg-[#f8f9fc] shadow-[0_24px_70px_rgba(37,40,58,.13),0_2px_0_rgba(255,255,255,.95)_inset,0_-1px_0_rgba(37,40,58,.04)_inset]">
        <header className="flex h-[44px] items-center justify-between border-b border-[#dfe3eb] bg-[linear-gradient(180deg,#fff,#f7f8fa)] px-5 py-1.5 shadow-[0_1px_0_rgba(255,255,255,.95)_inset,0_-1px_0_rgba(37,40,58,.03)_inset]" style={{ WebkitAppRegion: 'drag' } as CSSProperties}>
          <div className="flex items-center gap-3 font-bold">
            <div className="grid size-8 place-items-center rounded-[10px] bg-[linear-gradient(145deg,#6679e7,#394baf)] shadow-[0_5px_13px_rgba(72,91,190,.25),0_1px_0_rgba(255,255,255,.2)_inset]"><Boxes size={18} className="text-white" /></div>
            <span className="text-[18px] font-bold tracking-[.01em]">{appConfig.title}</span>
          </div>
          <div className="flex items-center gap-0.5 pr-1" style={{ WebkitAppRegion: 'no-drag' } as CSSProperties}>
            <button title="Minimize" onClick={() => Window.Minimise()} className="grid size-10 place-items-center text-[#969dac] hover:bg-[#f1f3f6]"><span className="mb-1 h-[2px] w-4 bg-current" /></button>
            <button title={maximised ? 'Restore' : 'Maximize'} onClick={toggleMaximise} className="grid size-10 place-items-center text-[#969dac] hover:bg-[#f1f3f6]"><span className="size-4 rounded-[3px] border-2 border-current" /></button>
            <button title="Close" onClick={() => Window.Close()} className="grid size-10 place-items-center text-[#969dac] hover:bg-[#f1f3f6] hover:text-[#d95a60]"><X size={19} strokeWidth={2} /></button>
          </div>
        </header>

        <div className={`grid min-h-0 ${sidebarResizing ? 'select-none' : ''}`} style={{ gridTemplateColumns: contentColumns }}>
          <aside className="relative flex min-h-0 flex-col items-center border-r border-[#dfe3eb] bg-[linear-gradient(90deg,#fff,#f8f9fb)] py-5 shadow-[1px_0_0_rgba(255,255,255,.9)_inset,6px_0_18px_rgba(37,40,58,.025)]">
            {!sidebarResizing && <div className="mb-8 h-px" />}
            {!sidebarCollapsed && (
              <button
                onPointerDown={(event) => { event.preventDefault(); dispatch(setSidebarResizing(true)) }}
                title="Drag to resize sidebar"
                className="absolute right-0 top-0 h-full w-1 cursor-col-resize hover:bg-[#25283a]/10"
                aria-label="Resize sidebar"
              />
            )}
            <nav className={`flex w-full flex-col gap-2 ${sidebarCollapsed ? 'items-center' : 'px-3'}`} aria-label="Main navigation">
              {appConfig.navigation.map((item) => {
                const Icon = icons[item.id as View]
                const active = view === item.id
                return (
                  <button
                    key={item.id}
                    title={item.label}
                    onClick={() => dispatch(setView(item.id as View))}
                    className={`flex items-center rounded-2xl transition ${sidebarCollapsed ? 'size-12 justify-center' : 'h-12 w-full gap-3 px-3'} ${active ? 'bg-[#edf0ff] text-[#5367d8] shadow-[0_5px_16px_rgba(83,103,216,.10)]' : 'text-[#939bad] hover:bg-[#f3f5fa] hover:text-[#4c5674]'}`}
                  >
                    <Icon size={20} strokeWidth={1.8} />
                    {!sidebarCollapsed && <span className="text-[15px] font-bold">{item.label}</span>}
                  </button>
                )
              })}
            </nav>
            <button
              onClick={() => dispatch(toggleSidebar())}
              title={sidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
              className={`absolute top-5 ${sidebarCollapsed ? '-right-4' : 'right-3'} z-10 grid size-8 place-items-center rounded-full border border-[#edf0f4] bg-white text-[#aab1c1] shadow-[0_5px_16px_rgba(37,40,58,.10)]`}
            >
              {sidebarCollapsed ? <PanelLeftOpen size={14} /> : <PanelLeftClose size={14} />}
            </button>
            <div className={`mt-auto flex flex-col gap-2 ${sidebarCollapsed ? 'items-center' : 'w-full px-3'}`}>
              <button title="Settings" className={`${sidebarCollapsed ? 'grid size-12 place-items-center' : 'flex h-12 w-full items-center gap-3 px-3'} rounded-2xl text-[#b4bac8] hover:bg-[#f3f5f8]`}><Settings size={20} strokeWidth={1.7} />{!sidebarCollapsed && <span className="text-[15px] font-bold">Settings</span>}</button>
              <button title="Help" onClick={() => dispatch(setView("docs"))} className={`${sidebarCollapsed ? 'grid size-12 place-items-center' : 'flex h-12 w-full items-center gap-3 px-3'} rounded-2xl text-[#b4bac8] hover:bg-[#f3f5f8]`}><CircleHelp size={20} strokeWidth={1.7} />{!sidebarCollapsed && <span className="text-[15px] font-bold">Help</span>}</button>
            </div>
          </aside>

          <main className="min-w-0 overflow-y-auto px-4 py-5 sm:px-6 sm:py-7 2xl:px-10">
            {children}
          </main>
        </div>
      </div>
    </div>
  )
}
