// The Help menu (Release 2 spec B6). ONE menu, opened through components/feedbackDoor.js by the rail's Help row, a
// page's own "?" (the Journal and Settings headers) and the phone More sheet; components/help/HelpHost.jsx renders it.
// A lazy chunk: nothing here is in the entry.
//
// Wider than 1024 it is a popover: role="menu", rows role="menuitem", the arrow keys walk them, Home and End jump,
// Escape and a press outside close it. From the rail it sits to the right of the Help row, bottom edges aligned; from
// a page's own "?" it hangs under it, right edges aligned. At 1024 and narrower the same rows are the house bottom
// sheet titled "Help".
//
// ⛔ No backdrop: a press outside closes the menu and still reaches what was pressed (a capture listener that never
// stops the event). ⛔ No key listener on the document: Escape and the arrows are handled on the menu itself, where
// the focus is (pages/command/keyListenerCensus.test.js).
import { useCallback, useEffect, useId, useRef, useState, useSyncExternalStore } from 'react'
import { useNavigate } from 'react-router-dom'
import { useAuth } from '../../context/AuthContext'
import { useIsTouch } from '../../hooks/useBreakpoint'
import Sheet from '../mobile/Sheet'
import { shortcutsHostOpen, subscribeHelpHosts } from '../feedbackDoor'
import { notebookFlag } from '../../pages/journal-2-0/lib/offline/notebookFlags'
import { checklistEnabled } from '../../pages/journal-2-0/components/notebook/onboarding/gettingStartedPref'
import { isMacLike, shortcutHint } from './reportCopy'
import { HELP_MENU_EVENT, helpMenuRows, placeMenu, reportsRowName, unreadWords } from './helpMenuRows'
import styles from './HelpMenu.module.css'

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

export default function HelpMenu({ returnTo = null, anchored = false, unread = 0, onClose, onReport }) {
  const { isPaid } = useAuth()
  const navigate = useNavigate()
  const inSheet = useIsTouch()                       // 1024 and narrower: the bottom sheet
  const hasShortcuts = useSyncExternalStore(subscribeHelpHosts, hasShortcutsHost, () => false)
  const listRef = useRef(null)
  const uid = useId()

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
    return placeMenu(el?.getBoundingClientRect?.() || null, viewportNow(), { beside: Boolean(el?.hasAttribute?.('data-help-row')) })
  }, [anchorEl])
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
  // Opening the popover moves focus onto its first row, so the arrow keys and Escape work at once.
  useEffect(() => {
    if (inSheet) return
    listRef.current?.querySelector('[role="menuitem"]')?.focus({ preventScroll: true })
  }, [inSheet])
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

  const chosen = useRef(false)     // a row was pressed: a second press in the same frame does nothing
  function choose(row) {
    if (chosen.current) return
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

  const words = unreadWords(unread)
  const list = (
    <div
      ref={listRef}
      role="menu"
      aria-label="Help"
      aria-orientation="vertical"
      tabIndex={-1}
      data-help-menu=""
      data-report-skip=""
      data-help-anchored={!inSheet && anchored ? '' : undefined}
      className={`${styles.list} ${inSheet ? styles.inSheet : styles.menu}`}
      style={inSheet ? undefined : pos || undefined}
      onKeyDown={onKeyDown}
    >
      {groups.map((g) => {
        // "Your reports" is one row under a hairline with no label of its own: a group named by its only row is read
        // out twice ("Your reports, group, Your reports"), so that one is a plain wrapper.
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
                aria-label={row.key === 'reports' ? reportsRowName(unread) : undefined}
                aria-keyshortcuts={row.key === 'problem' && !inSheet ? (mac ? 'Meta+Shift+U' : 'Control+Shift+U') : undefined}
                onClick={() => choose(row)}
              >
                <span className={styles.itemLabel}>{row.label}</span>
                {row.key === 'problem' && !inSheet && <span className={styles.hint} aria-hidden="true">{shortcutHint(mac)}</span>}
                {row.key === 'reports' && words && <span className={styles.unread} data-help-unread="" aria-hidden="true">{words}</span>}
              </button>
            ))}
          </div>
        )
      })}
    </div>
  )

  if (inSheet) {
    // the same graphite as the report panel its rows open (ReportFrame.jsx), on every app theme
    return (
      <Sheet open onClose={onClose} variant="bottom-sheet" labelledByTitle returnFocusTo={returnTo}
        title={<h2 className={styles.sheetTitle}>Help</h2>}
        className={`uct-sig ${styles.sheet}`} bodyClassName={styles.sheetBody}>
        {list}
      </Sheet>
    )
  }
  return list
}
