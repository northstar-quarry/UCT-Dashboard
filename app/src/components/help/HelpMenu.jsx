// The Help menu (Release 2 spec B6). ONE menu, opened through components/feedbackDoor.js by the rail's Help row, a
// page's own "?" (the Journal and Settings headers) and the phone More sheet; components/help/HelpHost.jsx renders it.
// A lazy chunk: nothing here is in the entry.
//
// Wider than 1024 it is a popover: role="menu", rows role="menuitem", the arrow keys walk them, Home and End jump,
// Escape and a press outside close it. From the rail it sits to the right of the Help row, bottom edges aligned; from
// a page's own "?" it hangs under it, right edges aligned. At 1024 and narrower the same rows are the house bottom
// sheet titled "Help".
//
// "What's new" (Release 6 spec B6) does not leave the menu: its row swaps the rows for the list of published weeks
// (WhatsNewView.jsx, a lazy chunk of its own), in the same popover or the same sheet. Which of the two is on screen is
// held HERE, so it survives the window crossing 1024 in either direction. The view's back button and Escape return
// to the rows with focus on the row; a second Escape closes the menu. "Search help" (2026-12-26) is a second such
// view (HelpSearchView.jsx): the same frame, the same way back.
//
// Said first when something is known to be wrong (the owner's notice, or a part of the service that is not working):
// one row above the others, which goes to the Support page's status. Focus still opens on "Report a problem".
//
// ⛔ No backdrop: a press outside closes the menu and still reaches what was pressed (a capture listener that never
// stops the event). ⛔ No key listener on the document: Escape and the arrows are handled on the menu itself, where
// the focus is (pages/command/keyListenerCensus.test.js).
import { Suspense, lazy, useCallback, useEffect, useId, useRef, useState, useSyncExternalStore } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { useAuth } from '../../context/AuthContext'
import { useIsTouch } from '../../hooks/useBreakpoint'
import Sheet from '../mobile/Sheet'
import { trapTabKey } from '../mobile/useFocusTrap'
import { shortcutsHostOpen, subscribeHelpHosts } from '../feedbackDoor'
import { SUPPORT_PATH } from '../helpAnchors'
import { notebookFlag } from '../../pages/journal-2-0/lib/offline/notebookFlags'
import { checklistEnabled } from '../../pages/journal-2-0/components/notebook/onboarding/gettingStartedPref'
import { REPORTS_HREF, isMacLike, shortcutHint } from './reportCopy'
import {
  HELP_MENU_EVENT, HELP_SEARCH_VIEW, MENU_WIDTH, VIEW_WIDTH, WHATS_NEW_VIEW, helpMenuRows, placeMenu, reportsRowName,
  unreadWords,
} from './helpMenuRows'
import { HELP_SEARCH_TITLE } from './helpSearchCopy'
import { knownIssueLine } from './knownIssue'
import useWhatsNew from './useWhatsNew'
import { WHATS_NEW_TITLE, whatsNewRowName } from './whatsNewCopy'
import styles from './HelpMenu.module.css'
import { menusOf } from '../chart/menusOf'
import { SheetSkin } from '../mobile/sheetSkin'

// The list of weeks is fetched as code on the first press of its row: the menu's own chunk stays as small as it was.
const WhatsNewView = lazy(() => import('./WhatsNewView'))
// The search, with the matcher and the answers' loader, comes the same way on the first press of "Search help".
const HelpSearchView = lazy(() => import('./HelpSearchView'))
const VIEW_TITLE = { [WHATS_NEW_VIEW]: WHATS_NEW_TITLE, [HELP_SEARCH_VIEW]: HELP_SEARCH_TITLE }

/** The sheet's outermost element, opened from a page whose own menus wear the member's theme (ReportFrame.jsx does the same). */
const THEMED = Object.freeze({ 'data-menus': 'theme' })
const phoneTouchNow = () => typeof window !== 'undefined' && typeof window.matchMedia === 'function'
  && window.matchMedia('(pointer: coarse) and (max-width: 640px)').matches
const hasShortcutsHost = () => Boolean(shortcutsHostOpen())
const viewportNow = () => ({ w: window.innerWidth, h: window.innerHeight })

/** The rail's Help row, when it is on screen: the menu's home when nothing else anchors it. */
function railRow() {
  const el = typeof document !== 'undefined' ? document.querySelector('[data-help-row]') : null
  const r = el?.getBoundingClientRect?.()
  return r && (r.width > 0 || r.height > 0) ? el : null
}

export default function HelpMenu({ returnTo = null, anchored = false, unread = 0, status = null, onClose, onReport, onReports }) {
  const { isPaid, user } = useAuth()
  const navigate = useNavigate()
  const { pathname } = useLocation()
  const known = knownIssueLine(status)
  const inSheet = useIsTouch()                       // 1024 and narrower: the bottom sheet
  const menus = menusOf(returnTo)                    // 'theme' when a page whose own menus wear the member's theme opened it (the Journal)
  const hasShortcuts = useSyncExternalStore(subscribeHelpHosts, hasShortcutsHost, () => false)
  const listRef = useRef(null)
  const uid = useId()
  // 'rows', or the view a row opened in their place. Held here, above the popover and the sheet, so the window
  // crossing 1024 with the list open leaves the list open.
  const [view, setView] = useState('rows')
  const inView = view !== 'rows'
  const whatsNew = useWhatsNew(Boolean(user))

  // Only a definite "not paid" trims the menu (the auth answer can arrive after the first press).
  const groups = helpMenuRows({
    paid: isPaid !== false, hasShortcuts, toursOn: checklistEnabled(notebookFlag), phoneTouch: phoneTouchNow(),
  })
  const mac = isMacLike()

  // ── where the popover goes ──
  // The opener that asked to be the anchor (a toggle), else the rail's Help row when it is on screen.
  const anchorEl = useCallback(() => {
    if (anchored && returnTo?.isConnected) return returnTo
    return railRow()
  }, [anchored, returnTo])
  const place = useCallback(() => {
    const el = anchorEl()
    return placeMenu(el?.getBoundingClientRect?.() || null, viewportNow(), {
      beside: Boolean(el?.hasAttribute?.('data-help-row')), width: inView ? VIEW_WIDTH : MENU_WIDTH,
    })
  }, [anchorEl, inView])
  // Read while rendering (the opener is already on screen), and read again when the opener changes with the menu open.
  const [placed, setPlaced] = useState(() => ({ place, inSheet, pos: inSheet ? null : place() }))
  if (placed.place !== place || placed.inSheet !== inSheet) setPlaced({ place, inSheet, pos: inSheet ? null : place() })
  const pos = placed.pos
  useEffect(() => {
    if (inSheet) return undefined
    let frame = 0
    const again = () => {
      if (frame) return
      frame = window.requestAnimationFrame(() => { frame = 0; setPlaced({ place, inSheet, pos: place() }) })
    }
    window.addEventListener('resize', again)
    window.addEventListener('scroll', again, true)     // a page's own "?" can scroll with its header
    // the rail widens when its Help row is pressed from the keyboard: the menu keeps clear of the row as it does
    const el = anchorEl()
    const watch = el && typeof ResizeObserver === 'function' ? new ResizeObserver(again) : null
    watch?.observe(el)
    return () => {
      if (frame) window.cancelAnimationFrame(frame)
      window.removeEventListener('resize', again)
      window.removeEventListener('scroll', again, true)
      watch?.disconnect()
    }
  }, [inSheet, place, anchorEl])

  // ── open and close ──
  // Whoever opened it hears both (the rail's Help row holds aria-expanded from this).
  useEffect(() => {
    const say = (open) => window.dispatchEvent(new CustomEvent(HELP_MENU_EVENT, { detail: { open, returnTo } }))
    say(true)
    return () => say(false)
  }, [returnTo])
  // Focus goes back to the opener when it went down with the menu (Escape, a row chosen); a member who pressed
  // something else keeps the focus that press gave them. The sheet hands its own focus back (returnFocusTo).
  useEffect(() => () => {
    const lost = !document.activeElement || document.activeElement === document.body
    if (lost && returnTo?.isConnected) returnTo.focus?.({ preventScroll: true })
  }, [returnTo])
  // Opening the popover moves focus onto its first row, so the arrow keys and Escape work at once. Coming back from a
  // view puts it on the row that opened the view (popover and sheet alike). Entering a view, the view's own title
  // takes focus when it arrives (WhatsNewView.jsx); until its code has loaded the box holds it, so Escape still works.
  const rowToFocus = useRef(null)
  useEffect(() => {
    const box = listRef.current
    if (inView) {
      if (box && !box.contains(document.activeElement)) box.focus({ preventScroll: true })
      return
    }
    const key = rowToFocus.current
    rowToFocus.current = null
    const row = key ? box?.querySelector(`[data-help-item="${key}"]`) : null
    if (row) { row.focus({ preventScroll: true }); return }
    if (inSheet) return
    // the first row to act on, not the line that says what is known to be wrong
    box?.querySelector('[role="menuitem"]:not([data-help-known])')?.focus({ preventScroll: true })
  }, [inSheet, inView])
  // A press outside closes it and still lands on what was pressed. The opener closes it with its own press (a toggle).
  useEffect(() => {
    if (inSheet) return undefined
    const onDown = (e) => {
      if (listRef.current?.contains(e.target) || returnTo?.contains?.(e.target)) return
      onClose?.()
    }
    document.addEventListener('pointerdown', onDown, true)
    return () => document.removeEventListener('pointerdown', onDown, true)
  }, [inSheet, returnTo, onClose])

  // ── "What's new": the list in place of the rows ──
  // The row's dot goes when the list has been on screen once: the newest week is stored as opened (one write).
  const [listShown, setListShown] = useState(false)
  const onListShown = useCallback(() => setListShown(true), [])
  const { unread: weekUnread, markSeen } = whatsNew
  useEffect(() => {
    if (listShown && weekUnread) markSeen()
  }, [listShown, weekUnread, markSeen])
  const back = useCallback(() => {
    rowToFocus.current = view          // a view's name is its row's key (helpMenuRows.js)
    setListShown(false)
    setView('rows')
  }, [view])
  // ⛔ The sheet answers Escape itself, on the document, and calls onClose without saying why (mobile/Sheet.jsx), and
  // this file may hold no key listener of its own on the document. Escape with the list open goes back to the rows;
  // the backdrop, a drag, the browser's Back and the close button really close.
  // The event the sheet hands over is the one read (its close button's press: never Escape). For Escape, the
  // backdrop, a drag and Back the sheet hands over nothing, and only then is the event being handled asked for.
  const closeSheet = useCallback((given) => {
    const handed = given && typeof given === 'object' && typeof given.type === 'string' ? given : null
    const ev = handed || (typeof window !== 'undefined' ? window.event : null)
    if (inView && ev && ev.key === 'Escape') { back(); return }
    onClose?.()
  }, [inView, back, onClose])

  const chosen = useRef(false)     // a row was pressed: a second press in the same frame does nothing
  function choose(row) {
    if (chosen.current) return
    if (row.view) {
      // the menu stays open: the rows give way to the view
      setView(row.view)
      return
    }
    chosen.current = true
    if (row.report) {
      // ⛔ Only onReport, never onClose: the host closes this menu itself as it opens the panel (HelpHost showPanel),
      // and it reads what was under the menu WHILE the menu is still open, to decide whether the panel is a card,
      // a sheet or a modal over another dialog. Closing first would have it read the page a frame too late.
      onReport?.(row.report)
      return
    }
    if (row.shortcuts) {
      // Focus goes back to the opener FIRST, so the shortcut sheet records it as the place to return to.
      const open = shortcutsHostOpen()
      if (returnTo?.isConnected) returnTo.focus?.({ preventScroll: true })
      onClose?.()
      open?.()
      return
    }
    if (row.reports && typeof onReports === 'function' && pathname !== REPORTS_HREF) {
      // the member's conversations open in the report panel, over the page they are on. ⛔ Only onReports, never
      // onClose, for the reason above. On the Support page itself the list is already the page: the row goes there.
      onReports()
      return
    }
    onClose?.()
    navigate(row.href)
  }

  function onKeyDown(e) {
    const items = Array.from(listRef.current?.querySelectorAll('[role="menuitem"]') || [])
    if (!items.length) return
    const at = items.indexOf(document.activeElement)
    let to = null
    if (e.key === 'ArrowDown') to = items[(at + 1) % items.length]
    else if (e.key === 'ArrowUp') to = items[(at - 1 + items.length) % items.length]
    else if (e.key === 'Home') to = items[0]
    else if (e.key === 'End') to = items[items.length - 1]
    if (to) { e.preventDefault(); to.focus(); return }
    if (inSheet) return                                  // the sheet owns Escape and Tab
    if (e.key === 'Escape' || e.key === 'Tab') {
      // Tab leaves a menu: it closes, and focus is back on the control that opened it
      e.preventDefault()
      e.stopPropagation()
      if (returnTo?.isConnected) returnTo.focus?.({ preventScroll: true })
      onClose?.()
    }
  }

  // The view's foot, "Report a problem": the same door as the row of that name.
  function reportFromView() {
    if (chosen.current) return
    chosen.current = true
    onReport?.('problem')
  }
  // The search's foot, "Ask a question": the panel opens as a question, holding what was typed.
  function askFromSearch(words) {
    if (chosen.current) return
    chosen.current = true
    onReport?.('question', typeof words === 'string' ? words : '')
  }
  function goFromView(href) {
    onClose?.()
    navigate(href)
  }
  function onViewKeyDown(e) {
    if (inSheet) return                                  // the sheet owns Escape (closeSheet above) and Tab
    if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      back()
      return
    }
    // the list is not a menu: Tab walks its controls and stays inside, as in a dialog
    if (e.key === 'Tab') trapTabKey(e, listRef.current)
  }

  const words = unreadWords(unread)
  const rowName = (row) => {
    if (row.key === 'reports') return reportsRowName(unread)
    if (row.view === WHATS_NEW_VIEW) return whatsNewRowName(weekUnread)
    return undefined
  }
  const list = inView ? (
    <div
      ref={listRef}
      role={inSheet ? undefined : 'dialog'}
      aria-label={inSheet ? undefined : VIEW_TITLE[view]}
      tabIndex={-1}
      data-help-menu=""
      data-menus={menus}
      data-help-view={view}
      data-report-skip=""
      data-help-anchored={!inSheet && anchored ? '' : undefined}
      className={`${styles.list} ${inSheet ? styles.viewInSheet : `${styles.menu} ${styles.viewMenu}`}`}
      style={inSheet ? undefined : pos || undefined}
      onKeyDown={onViewKeyDown}
    >
      <Suspense fallback={<div className={styles.viewWait} aria-busy="true" />}>
        {view === HELP_SEARCH_VIEW ? (
          <HelpSearchView pathname={pathname} onBack={back} onAsk={askFromSearch} onGo={goFromView} onLeave={onClose}
            onClose={inSheet ? onClose : undefined} />
        ) : (
          <WhatsNewView weeks={whatsNew.weeks} state={whatsNew.state} onBack={back} onReport={reportFromView}
            onRetry={whatsNew.retry} onShown={onListShown} onClose={inSheet ? onClose : undefined} />
        )}
      </Suspense>
    </div>
  ) : (
    <div
      ref={listRef}
      role="menu"
      aria-label="Help"
      aria-orientation="vertical"
      tabIndex={-1}
      data-help-menu=""
      data-menus={menus}
      data-report-skip=""
      data-help-anchored={!inSheet && anchored ? '' : undefined}
      className={`${styles.list} ${inSheet ? styles.inSheet : styles.menu}`}
      style={inSheet ? undefined : pos || undefined}
      onKeyDown={onKeyDown}
    >
      {known ? (
        <button type="button" role="menuitem" data-help-item="known" data-help-known="" className={`${styles.item} ${styles.known}`}
          aria-label={`Known problem: ${known}`} onClick={() => choose({ key: 'known', href: SUPPORT_PATH })}>
          <span className={styles.knownText}>{known}</span>
        </button>
      ) : null}
      {groups.map((g) => {
        // "Your reports" and "What's new" sit under a hairline with no label of their own: a group named by its first
        // row is read out twice ("Your reports, group, Your reports"), so that one is a plain wrapper.
        const own = g.key === 'reports'
        const labelId = `${uid}-${g.key}`
        return (
          <div key={g.key} role={own ? undefined : 'group'} aria-labelledby={own ? undefined : labelId}
            data-help-group={g.key} className={`${styles.group} ${own ? styles.groupLast : ''}`}>
            {!own && <div id={labelId} className={styles.groupLabel}>{g.label}</div>}
            {g.rows.map((row) => (
              <button
                key={row.key}
                type="button"
                role="menuitem"
                data-help-item={row.key}
                className={styles.item}
                aria-label={rowName(row)}
                aria-haspopup={row.view ? 'dialog' : undefined}
                aria-keyshortcuts={row.key === 'problem' && !inSheet ? (mac ? 'Meta+Shift+U' : 'Control+Shift+U') : undefined}
                onClick={() => choose(row)}
              >
                <span className={styles.itemLabel}>{row.label}</span>
                {row.key === 'problem' && !inSheet && <span className={styles.hint} aria-hidden="true">{shortcutHint(mac)}</span>}
                {row.key === 'reports' && words && <span className={styles.unread} data-help-unread="" aria-hidden="true">{words}</span>}
                {/* a published week not opened yet: the same gold dot, with no words (the row's name says it) */}
                {row.view === WHATS_NEW_VIEW && weekUnread && <span className={styles.unread} data-help-new="" aria-hidden="true" />}
              </button>
            ))}
          </div>
        )
      })}
    </div>
  )

  if (inSheet) {
    // the same panel as the report panel its rows open (ReportFrame.jsx): graphite on every app theme, the member's theme in the Journal.
    // The list brings its own head (back, title, close) and scrolls inside itself, so with it open the sheet shows no
    // title of its own and its body stands still.
    return (
      <SheetSkin.Provider value={menus ? THEMED : null}>
      <Sheet open onClose={closeSheet} variant="bottom-sheet" labelledByTitle returnFocusTo={returnTo}
        title={inView ? undefined : <h2 className={styles.sheetTitle}>Help</h2>}
        ariaLabel={inView ? VIEW_TITLE[view] : undefined}
        className={`uct-sig ${styles.sheet}`} bodyClassName={inView ? styles.sheetBodyView : styles.sheetBody}>
        {list}
      </Sheet>
      </SheetSkin.Provider>
    )
  }
  return list
}
