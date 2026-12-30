import { useCallback, useEffect, useRef, useState } from 'react'
import { useIsPhone } from '../../../../../hooks/useBreakpoint'
import WidgetsTab from './WidgetsTab'
import RoutinesTab from './RoutinesTab'
import TrackersTab from './TrackersTab'
import Window from '../library/Window'
import p from '../library/parts.module.css'
import { TABS, TAB_KEYS } from './myToolsLib'
import styles from './myTools.module.css'

/**
 * My tools (spec 5.8): the one place a member manages what they built. Three tabs, Widgets · Routines · Trackers.
 * Templates have a room of their own (Manage templates, in the same menu this opens from).
 *
 * Desktop: a window that keeps its size from tab to tab. Touch: the Sheet's own touch form; at 640 px and narrower a
 * FULL-SCREEN sheet. A press on a row opens it; the rest of what it can do is in its "…" (a ContextPopover).
 *
 * The Sheet owns the dialog contract: it traps Tab inside, focuses the panel, closes on Escape (only when it is the
 * topmost sheet), and returns focus to whatever opened it. Panels inside the Widgets tab (a widget's notes, its
 * version history, rename, delete) push in place inside this ONE sheet, so Escape there goes back one level first
 * (WidgetsTab's own key handler runs before the Sheet's).
 *
 * ⛔ LAZY: mounted only by openMyTools.js, which only dynamic imports reach.
 */
export default function MyToolsSheet({ onClose, tab = 'widgets', defId = null, editor = null, uid = null, navigate = null, seek = 0 }) {
  const phone = useIsPhone()
  const [active, setActive] = useState(TAB_KEYS.includes(tab) ? tab : 'widgets')
  const tabsRef = useRef(null)

  // Closing is once: the back button, a note link's own history move and the close button can all arrive together.
  const closed = useRef(false)
  const closeOnce = useCallback(() => {
    if (closed.current) return
    closed.current = true
    onClose?.()
  }, [onClose])
  // Any other history move (a note link's own pushState + synthetic popstate) closes My tools too. The back button
  // itself pops the Sheet's own history entry (components/mobile/useSheetHistory.js), which closes it without
  // reaching this listener; closeOnce covers the two arriving together.
  useEffect(() => {
    window.addEventListener('popstate', closeOnce)
    return () => window.removeEventListener('popstate', closeOnce)
  }, [closeOnce])
  // Asked again while open (openMyTools called again): show the tab asked for; a widget is on the Widgets tab.
  const [seenSeek, setSeenSeek] = useState(seek)
  if (seek !== seenSeek) {
    setSeenSeek(seek)
    setActive(defId ? 'widgets' : (TAB_KEYS.includes(tab) ? tab : 'widgets'))
  }

  // Arrow keys move between the tabs (the tabs pattern): the tab that takes focus is the one shown.
  const onTabsKey = useCallback((e) => {
    const step = { ArrowRight: 1, ArrowLeft: -1, Home: 'first', End: 'last' }[e.key]
    if (step == null) return
    const at = TAB_KEYS.indexOf(active)
    const next = step === 'first' ? 0 : step === 'last' ? TAB_KEYS.length - 1
      : (at + step + TAB_KEYS.length) % TAB_KEYS.length
    e.preventDefault()
    setActive(TAB_KEYS[next])
    const buttons = tabsRef.current?.querySelectorAll('[role="tab"]')
    buttons?.[next]?.focus()
  }, [active])

  const label = TABS.find(([k]) => k === active)?.[1] || 'Widgets'
  return (
    <Window open onClose={closeOnce} title="My tools" variant={phone ? 'fullscreen' : 'auto'} maxWidth={640} steady={!phone}>
      <div data-testid="my-tools" data-phone={phone ? '' : undefined}>
        <div ref={tabsRef} className={`${p.tabs} ${styles.tabs}`} role="tablist" aria-label="My tools" onKeyDown={onTabsKey}>
          {TABS.map(([key, l]) => (
            <button key={key} type="button" role="tab" className={p.tab} aria-selected={key === active}
              tabIndex={key === active ? 0 : -1} onClick={() => setActive(key)}>{l}</button>
          ))}
        </div>
        <div role="tabpanel" aria-label={label} className={styles.tabPanel} data-tab={active}>
          {active === 'widgets' && <WidgetsTab defId={defId} seek={seek} editor={editor} uid={uid} navigate={navigate} onCloseAll={closeOnce} />}
          {active === 'routines' && <RoutinesTab navigate={navigate} onCloseAll={closeOnce} />}
          {active === 'trackers' && <TrackersTab navigate={navigate} onCloseAll={closeOnce} />}
        </div>
      </div>
    </Window>
  )
}
