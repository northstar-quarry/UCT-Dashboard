// What Tools offers to read, on a computer and on a phone: rows for its menu, and the sheet each one opens. On a
// computer "?" opens the list of keys too, from anywhere on the page.
//   { rows: [{ key, icon, label, hint, run }], sheets }
import { Suspense, useContext, useEffect, useState } from 'react'
import { approvedChecklist } from '../../../components/howTo/howToChecklists'
import Sheet from '../../../components/mobile/Sheet'
import frame from './Window.module.css'
import { AuthContext } from '../../../context/AuthContext'
import lazy from '../../../utils/lazyWithRetry'
import { registerShortcuts } from '../../command/shortcutRegistry'
import focus from '../focus/FocusScreener.module.css'
import { isShortcutsKey } from '../focus/useShortcutsSheet'

const MethodologyPanel = lazy(() => import('../../../components/screener/MethodologyPanel'))
const StructureProvenance = lazy(() => import('../../../components/screener/StructureProvenance'))
const KeyList = lazy(() => import('./KeyList'))
// A chart has a list of keys of its own, and "?" opens it while the chart is in use (its region: chart/pane/ChartPane.jsx).
const BEHIND = '[aria-modal="true"]' // a window is over the page
const CHART = '[role="region"][aria-label$="price chart"]'

/** `keys`: this page has the keys, and is what "?" is for just now. `steps`: whose "How to use this screen" it is. */
export default function useHelp({ keys = false, steps = 'screener.stocks' } = {}) {
  const howTo = useContext(AuthContext)?.howToChecklistsEnabled === true ? approvedChecklist(steps) : null
  const [open, setOpen] = useState(null) // the key of the page that is open
  // Before any chart hears it: with none in use yet, every chart on the page would open its own list. A key that comes from the
  // document itself was pressed in a widget's own window (charts/popout/PopoutWindow.jsx), where a list here would not be seen.
  useEffect(() => (keys ? registerShortcuts({ 'screener.boardKeys': e => {
    if (e.target === document || !isShortcutsKey(e) || e.target.closest(CHART) || document.querySelector(BEHIND)) return
    e.preventDefault()
    e.stopPropagation()
    setOpen('keys')
  } }) : undefined), [keys])
  const pages = [
    howTo && { key: 'howto', icon: 'education', label: howTo.title || 'How to use this screen', width: 560, body: <ol className={focus.howToSteps}>{howTo.steps.map(t => <li key={t}>{t}</li>)}</ol> },
    { key: 'methodology', icon: 'book', label: 'Methodology', hint: 'What every column means and where it comes from', width: 880, body: <MethodologyPanel /> },
    { key: 'library', icon: 'library', label: 'Structure library', hint: 'Every setup, and how it is found', width: 880, body: <StructureProvenance /> },
    keys && { key: 'keys', icon: 'info', label: 'Keyboard shortcuts', hint: 'Or press ?', width: 460, body: <KeyList /> },
  ].filter(Boolean)
  return {
    rows: pages.map(({ key, icon, label, hint }) => ({ key, icon, label, hint, run: () => setOpen(key) })),
    sheets: pages.map(p => (
      <Sheet key={p.key} open={open === p.key} onClose={() => setOpen(null)} variant="auto" className={frame.window} title={p.label} ariaLabel={p.label} maxWidth={p.width}>
        {open === p.key && <Suspense fallback={null}>{p.body}</Suspense>}
      </Sheet>
    )),
  }
}
