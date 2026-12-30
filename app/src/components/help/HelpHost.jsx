// The Help host (Release 2 spec E2): the ONE thing in the entry chunk that answers the Help door
// (components/feedbackDoor.js). It renders nothing until asked; the Help menu and the report panel are lazy chunks
// that load on the first press and never reload the page (components/lazyDoor.jsx).
//
// ⛔ BUNDLE (spec E6). No file under components/help except this one may be imported statically here or by anything
// always mounted: no words, no text box, no limits. Rail: components/help/helpBundle.rail.test.js.
import { Suspense, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { useAuth } from '../../context/AuthContext'
import useHideOnScroll from '../../hooks/useHideOnScroll'
import useScrollLocked from '../../hooks/useScrollLocked'
import useSupportStatus from '../../hooks/useSupportStatus'
import useSupportUnread from '../../hooks/useSupportUnread'
import { registerShortcuts } from '../../pages/command/shortcutRegistry'
import { onNotebookDoor } from '../../pages/journal-2-0/lib/notebookDoors'
import { HELP_DOORS, OPEN_FEEDBACK_EVENT, OPEN_REPORT_EVENT, markFeedbackMenuMounted, openReport } from '../feedbackDoor'
import { menusOf } from '../chart/menusOf'
import { DoorBody, DoorBoundary, lazyDoor } from '../lazyDoor'
import UIcon from '../ui/UIcon'
import { claimFirstRunStage } from '../firstRun/firstRunStage'

const menuDoor = lazyDoor(() => import('./HelpMenu'))
const panelDoor = lazyDoor(() => import('./ReportPanel'))

// Whose drafts the panel's chunk may be holding (module state: it outlives a sign-out, which unmounts the shell).
let draftsOwner
// (Both run only from a press, a key or an effect: there is always a document.)
const bodyLocked = () => document.body.style.overflow === 'hidden'
/** Focus goes back to the opener only when it went down with what closed (a member typing elsewhere keeps their place). */
const focusBack = (el) => {
  const at = document.activeElement
  if ((!at || at === document.body) && el && el.isConnected && typeof el.focus === 'function') el.focus()
}

// When a chunk cannot load (offline, or a build that has since been replaced): a plain link, which loads the page
// fresh. Small on purpose, and in the corner the panel would have taken.
const MISSED = {
  position: 'fixed', right: 16, bottom: 16, zIndex: 'var(--z-drawer)', display: 'flex', alignItems: 'center', gap: 4,
  maxWidth: 'calc(100vw - 32px)', boxSizing: 'border-box', padding: '4px 4px 4px 14px', borderRadius: 12,
  background: 'var(--signature-panel)', border: '1px solid var(--signature-outline)', boxShadow: 'var(--shadow-popover)',
  font: '500 13px var(--font-sans)', color: 'var(--signature-text)',
}
const MISSED_LINK = { color: 'var(--signature-bright)', minHeight: 44, display: 'inline-flex', alignItems: 'center' }
const MISSED_CLOSE = {
  width: 44, height: 44, flex: 'none', display: 'grid', placeItems: 'center', padding: 0, border: 0, borderRadius: 8,
  background: 'transparent', color: 'var(--signature-dim)', cursor: 'pointer',
}

function DoorMissed({ href, label, returnTo, onClose }) {
  const linkRef = useRef(null)
  useEffect(() => {
    linkRef.current?.focus()
    return () => focusBack(returnTo)
  }, [returnTo])
  return (
    <div className="uct-sig" role="status" data-help-missed="" data-menus={menusOf(returnTo)} style={MISSED}
      onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); onClose() } }}>
      <a ref={linkRef} href={href} style={MISSED_LINK}>{label}</a>
      <button type="button" aria-label="Close" style={MISSED_CLOSE} onClick={onClose}>
        <UIcon name="x" size={16} gold={false} />
      </button>
    </div>
  )
}

export default function HelpHost() {
  const { user, isPaid } = useAuth()
  const navigate = useNavigate()
  const { pathname } = useLocation()
  const [menu, setMenu] = useState(null)     // { returnTo, anchored, under, n } while the Help menu is open
  const [panel, setPanel] = useState(null)   // { kind, view, prefill, context, returnTo, overModal, n } while the panel is open
  const unread = useSupportUnread(Boolean(user) && menu != null)
  // What is known to be wrong right now (the owner's notice, a part that is not working): asked for only while the
  // menu or the panel is open, and handed to them as it came. This file holds no words of its own.
  const status = useSupportStatus(menu != null || panel != null)
  // what the listeners below read: written after every commit, before the browser can deliver the next key or press
  const live = useRef({})
  useLayoutEffect(() => { live.current = { menu, panel } })

  useEffect(() => markFeedbackMenuMounted(), [])

  // While the Help menu or the panel is up it holds the first-run stage (components/firstRun/firstRunStage.js, a
  // few lines the shell already loads), so a one-time tip waits for it to close. On the live site "Meet Compass"
  // sat across the middle of the report panel (2026-12-27).
  const helpOpen = menu != null || panel != null
  useEffect(() => (helpOpen ? claimFirstRunStage() : undefined), [helpOpen])

  // the Help menu is transient: it closes on a change of page (a report being written stays)
  const [menuPath, setMenuPath] = useState(pathname)
  if (menuPath !== pathname) { setMenuPath(pathname); if (menu) setMenu(null) }

  // another member on this page: nobody reads the last one's unsent words
  const memberId = user?.id ?? null
  useEffect(() => {
    if (draftsOwner !== undefined && draftsOwner !== memberId) panelDoor.loaded()?.default?.resetDrafts?.()
    draftsOwner = memberId
  }, [memberId])

  useEffect(() => {
    let n = 0
    const showPanel = (d = {}) => {
      // Another dialog is up: the panel opens OVER it, never as a card under its scrim. Read from the page itself at
      // this instant (a hook's copy can be a render behind). The Help menu's own sheet locks the page too, and it is
      // closing as the panel opens, so with the menu open what counts is what was up under IT; a panel that is
      // already open keeps its answer.
      const { menu: openMenu, panel: openPanel } = live.current
      // The tab is being recorded for the panel that is open (it is out of the way meanwhile): a Help door pressed
      // now stops the recording and brings that panel back with it. A new panel in its place would drop it.
      if (openPanel && panelDoor.loaded()?.default?.stopRecording?.()) { setMenu(null); return }
      const overModal = openMenu ? openMenu.under : openPanel ? openPanel.overModal : bodyLocked()
      panelDoor.reset()
      setMenu(null)
      setPanel({
        kind: d.kind, view: d.view === 'reports' ? 'reports' : '', prefill: d.prefill || '', context: d.context || null,
        returnTo: d.returnTo || null, overModal, n: (n += 1),
      })
    }
    const onReport = (e) => showPanel(e.detail || {})
    const onFeedback = (e) => {
      const d = e.detail || {}
      // the old stars popup's door: an idea, in the panel
      if (d.mode === 'feedback') { showPanel({ kind: 'idea', returnTo: d.returnTo }); return }
      const open = live.current.menu
      // a page's own Help button is a toggle: pressed again while its menu is open, it closes
      if (d.toggle && open && open.returnTo && open.returnTo === d.returnTo) { setMenu(null); return }
      menuDoor.reset()
      setMenu({ returnTo: d.returnTo || null, anchored: Boolean(d.toggle && d.returnTo), under: open ? open.under : bodyLocked(), n: (n += 1) })
    }
    window.addEventListener(OPEN_REPORT_EVENT, onReport)
    window.addEventListener(OPEN_FEEDBACK_EVENT, onFeedback)
    // the command bar's rows (components/search/pageCommands.js): the palette has closed by the time a door fires
    const doors = Object.entries(HELP_DOORS).map(([kind, door]) => onNotebookDoor(door, () => { openReport({ kind }) }))
    let unbind = () => {}
    try {
      unbind = registerShortcuts({
        'help.report': (e) => {
          e.preventDefault()   // the browser's own use of the chord must not fire too
          // Open already: pressed from elsewhere in the page it brings focus to the panel (the loaded chunk's
          // takeFocus, which answers false when focus is already inside it); pressed inside the panel, it closes it.
          if (live.current.panel) {
            if (!panelDoor.loaded()?.default?.takeFocus?.()) setPanel(null)
            return
          }
          showPanel({ kind: 'problem', returnTo: document.activeElement })
        },
      })
    } catch { /* the chord is not declared, or another host holds it: every other door still works */ }
    return () => {
      window.removeEventListener(OPEN_REPORT_EVENT, onReport)
      window.removeEventListener(OPEN_FEEDBACK_EVENT, onFeedback)
      for (const off of doors) off()
      unbind()
    }
  }, [])

  const closeMenu = () => setMenu(null)
  const closePanel = () => setPanel(null)
  return (
    <>
      {menu && (
        <DoorBoundary key={menu.n} door={menuDoor}
          fallback={() => <DoorMissed href="/support" label="Open the Support page" returnTo={menu.returnTo} onClose={closeMenu} />}>
          <Suspense fallback={null}>
            <DoorBody door={menuDoor} returnTo={menu.returnTo} anchored={menu.anchored} unread={unread} status={status}
              onClose={closeMenu}
              onReport={(kind, prefill) => openReport({ kind, prefill: prefill || '', returnTo: menu.returnTo })}
              onReports={() => openReport({ view: 'reports', returnTo: menu.returnTo })} />
          </Suspense>
        </DoorBoundary>
      )}
      {panel && (
        <DoorBoundary key={panel.n} door={panelDoor}
          fallback={() => <DoorMissed href="/support?view=new" label="Report this on the Support page" returnTo={panel.returnTo} onClose={closePanel} />}>
          <Suspense fallback={null}>
            <DoorBody door={panelDoor} kind={panel.kind} view={panel.view} prefill={panel.prefill} context={panel.context}
              returnTo={panel.returnTo} overModal={panel.overModal} status={status}
              answers={Boolean(user) && isPaid !== false} onNavigate={navigate} onClose={closePanel} />
          </Suspense>
        </DoorBoundary>
      )}
    </>
  )
}

// Keeps hooks/useHideOnScroll.js and hooks/useScrollLocked.js in the entry chunk (spec E6, trap 1). The corner "?"
// that called them is gone, and their only other importer is the voice orb, an always-mounted lazy root: without this
// pin both hooks move into that root's budget. A bare import would be tree-shaken, so they are held on the component.
// Rail: components/help/helpBundle.rail.test.js.
HelpHost.entryPins = [useHideOnScroll, useScrollLocked]
