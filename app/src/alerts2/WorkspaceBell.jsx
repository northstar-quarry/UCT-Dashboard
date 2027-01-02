// app/src/alerts2/WorkspaceBell.jsx — Alerts v2: the bell on the workspace's top row (beside the camera and Merge).
//
// Inbox = what went off and site notices (GET /api/alerts, the same SWR key the center alert and AlertBell read).
// Active = every armed price alert (ALL_ALERTS_KEY, the key the Alerts widget and the chart's alert card read).
// Footer: Create alert, Test alert, Sounds, Mark all read, Clear all.
// Inbox rows (owner 12-28): hover shows Set again (a price alert: the alert window, filled in) and Delete; Clear all
// empties the Inbox. Both are kept with the member's alert settings (inboxHidden / inboxClearedAt), on every device.
import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useNavigate } from 'react-router-dom'
import useSWR from 'swr'
import { useAuth } from '../context/AuthContext'
import { ALL_ALERTS_KEY, alertState, isMoveAlert, moveText, optionTags } from '../lib/alertKinds'
import { alertPriceText } from '../lib/alertPrice'
import { setAlertSpotlight } from '../lib/alertSpotlight'
import { relativeTime } from '../lib/presentation/relativeTime'
import { stripMarkdown } from '../lib/inlineMarkdown'
import { popSampleAlert, openAlertSettings, openCreateAlert, popFromFeedRow, POP_EVENT, OPEN_BELL_EVENT } from './popBus'
import { ALERTS_TEST_TOOLS } from './flag'
import useAlertSettings from './alertSettings'
import { followsLine } from '../lib/alertKinds'
import { INBOX_KINDS, isMutedRow } from './inboxKinds'
import { deletePriceAlert, setPriceAlertPaused } from '../hooks/priceAlertEdits'
import jsonFetcher from '../utils/jsonFetcher'
import styles from './WorkspaceBell.module.css'

// When the bell was last opened, per user, so the badge counts only what came in since (row dots still show unread).
const SEEN_KEY = 'uct.alerts.bellSeenAt.v1'
const readSeen = (uid) => { try { return Number(JSON.parse(localStorage.getItem(SEEN_KEY) || '{}')[uid]) || 0 } catch { return 0 } }
const writeSeen = (uid, at) => {
  try { const m = JSON.parse(localStorage.getItem(SEEN_KEY) || '{}'); m[uid] = at; localStorage.setItem(SEEN_KEY, JSON.stringify(m)) } catch { /* private mode */ }
}
const stampOf = (a) => { const v = Date.parse(a?.timestamp); return Number.isFinite(v) ? v : 0 }

const fetcher = (url) => fetch(url, { credentials: 'same-origin' }).then((r) => (r.ok ? r.json() : []))
const BellIcon = ({ size = 16 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M6 8a6 6 0 1 1 12 0c0 7 3 9 3 9H3s3-2 3-9" /><path d="M10.3 21a1.94 1.94 0 0 0 3.4 0" />
  </svg>
)

export default function WorkspaceBell({ className = '' }) {
  const auth = useAuth()   // the board's own reader: it always mounts inside AuthProvider (and its tests mock exactly this)
  const userId = auth?.user?.id ?? null
  const navigate = useNavigate()
  const [open, setOpen] = useState(false)
  const [tab, setTab] = useState('inbox')
  const [choosing, setChoosing] = useState(false)   // Show in Inbox: the groups list, in place of the rows
  const [confirmRow, setConfirmRow] = useState(null)      // Delete asks first (an Inbox row's id, or armed-<id>)
  const [pos, setPos] = useState({ top: 48, right: 8 })
  const btnRef = useRef(null)
  const menuRef = useRef(null)
  // ⛔ PASSIVE READER of the feed. The app-wide center alert (alerts2/AlertPopHost, mounted by App for every page)
  // polls this same key every minute; the bell only reads that cache and never fetches or times anything itself, so
  // the workspace it sits in runs nothing of its own while it is away (ChartsWorkspace.routeLayer RL2). Its mutate()
  // asks the key's poller for a fresh read (a new alert, Clear all).
  const { data: feed, mutate } = useSWR(userId ? ['/api/alerts?limit=20', userId] : null, ([url]) => jsonFetcher(url),
    { revalidateOnMount: false, revalidateIfStale: false, revalidateOnFocus: false, revalidateOnReconnect: false, refreshInterval: 0 })
  const { data: all, mutate: mutateAll } = useSWR(open && userId ? ALL_ALERTS_KEY : null, fetcher)
  const { settings: alertCenter, save: saveAlertCenter } = useAlertSettings()
  const hidden = new Set(alertCenter.inboxHidden)
  const muted = alertCenter.inboxMuted
  const items = (Array.isArray(feed) ? feed : []).filter((a) => !hidden.has(String(a.id)) && (!alertCenter.inboxClearedAt || stampOf(a) > alertCenter.inboxClearedAt) && !isMutedRow(muted, a))
  const unread = items.filter((a) => !a.read).length
  // Unchecked = unread and newer than the last time the bell was opened, plus sample alerts popped since (not saved).
  const [seenAt, setSeenAt] = useState(() => readSeen(userId))
  useEffect(() => { setSeenAt(readSeen(userId)) }, [userId])
  // Sample alerts (Test) are never saved, so the bell keeps them here until the page reloads: listed in the Inbox
  // with a Sample tag, newest first, and counted like real ones.
  const [samples, setSamples] = useState([])
  const inbox = [...samples.filter((a) => !isMutedRow(muted, a)), ...items].sort((a, b) => stampOf(b) - stampOf(a))
  const toggleKind = (id) => saveAlertCenter({ inboxMuted: muted.includes(id) ? muted.filter((x) => x !== id) : [...muted, id] })
  const unchecked = inbox.filter((a) => !a.read && stampOf(a) > seenAt).length
  // The wiggle: on every alert that goes off, and whenever the unchecked count grows.
  const [wiggle, setWiggle] = useState(0)
  const lastCount = useRef(unchecked)
  useEffect(() => {
    if (unchecked > lastCount.current) setWiggle((w) => w + 1)
    lastCount.current = unchecked
  }, [unchecked])
  useEffect(() => {
    const onPop = (e) => {
      const d = e.detail || {}
      if (d.sample) {
        setSamples((s) => [{ id: d.id || `sample-${Date.now()}`, sample: true, read: false, timestamp: new Date().toISOString(),
          title: [d.sym, d.what].filter(Boolean).join(' '), message: d.kind || 'Alert', href: d.href || null }, ...s].slice(0, 20))
      }
      else mutate()
      setWiggle((w) => w + 1)
    }
    window.addEventListener(POP_EVENT, onPop)
    return () => window.removeEventListener(POP_EVENT, onPop)
  }, [mutate])
  const markChecked = (now) => {
    const at = Math.max(now, ...inbox.map(stampOf))
    writeSeen(userId, at); setSeenAt(at)
  }
  // openBell(tab) (popBus): the Alerts widget's Triggered tab opens the Inbox here. The first bell on the page claims it.
  const markRef = useRef(markChecked)
  useEffect(() => { markRef.current = markChecked })
  useEffect(() => {
    const onOpen = (e) => {
      const d = e.detail || {}
      if (d.claimed || !btnRef.current) return
      d.claimed = true
      const r = btnRef.current.getBoundingClientRect()
      setPos({ top: r.bottom + 6, right: Math.max(8, window.innerWidth - r.right - 4) })
      setTab(d.tab === 'active' ? 'active' : 'inbox')
      markRef.current(Date.now())
      setOpen(true)
    }
    window.addEventListener(OPEN_BELL_EVENT, onOpen)
    return () => window.removeEventListener(OPEN_BELL_EVENT, onOpen)
  }, [])
  const armed = (Array.isArray(all) ? all : []).filter((a) => alertState(a) === 'armed')
  // Active rows (owner 12-29): hover shows Edit, Pause / Resume and Delete, like the Inbox rows and the widget.
  const [busyArmed, setBusyArmed] = useState(null)
  const [armedErr, setArmedErr] = useState(null)
  const pauseArmed = async (a) => {
    setBusyArmed(a.id); setArmedErr(null)
    const r = await setPriceAlertPaused(a.id, !a.paused)
    if (!r.ok) setArmedErr(r.error)
    setBusyArmed(null); mutateAll()
  }
  const deleteArmed = async (a) => {
    setConfirmRow(null); setBusyArmed(a.id); setArmedErr(null)
    if (!(await deletePriceAlert(a.id))) setArmedErr('Not deleted: the server did not answer. Try again.')
    setBusyArmed(null); mutateAll()
  }

  useEffect(() => {
    if (!open) return undefined
    const onDown = (e) => {
      if (menuRef.current?.contains(e.target) || btnRef.current?.contains(e.target)) return
      setOpen(false)
    }
    document.addEventListener('mousedown', onDown)
    return () => document.removeEventListener('mousedown', onDown)
  }, [open])

  const markRead = async (id) => { await fetch(`/api/alerts/${id}/read`, { method: 'POST', credentials: 'same-origin' }).catch(() => {}); mutate() }
  const markAll = async () => {
    setSamples((s) => s.map((x) => ({ ...x, read: true })))
    await fetch('/api/alerts/read-all', { method: 'POST', credentials: 'same-origin' }).catch(() => {}); mutate() }
  const [confirmClear, setConfirmClear] = useState(false)
  const deleteRow = (a) => {
    setConfirmRow(null)
    if (a.sample) { setSamples((s) => s.filter((x) => x.id !== a.id)); return }
    if (!a.read) markRead(a.id)
    saveAlertCenter({ inboxHidden: [...alertCenter.inboxHidden, String(a.id)].slice(-300) })
  }
  const clearAll = (now) => {
    setConfirmClear(false)
    setSamples([])
    if (items.length) {
      if (unread) markAll()
      saveAlertCenter({ inboxClearedAt: Math.max(now, ...items.map(stampOf)), inboxHidden: [] })
    }
  }
  // Set again: the alert it came from, in the alert window (a triggered alert there sets a new one). A sample, or an
  // alert no longer listed, opens Create alert on its symbol.
  const setAgain = async (a) => {
    setOpen(false)
    const sym = a.sample ? String(a.title || '').split(' ')[0] : popFromFeedRow(a).sym
    const id = a.sample ? null : popFromFeedRow(a).alertId
    let row = null
    if (id) {
      try { const list = await fetcher(ALL_ALERTS_KEY); row = (Array.isArray(list) ? list : []).find((x) => String(x.id) === String(id)) || null } catch { row = null }
    }
    openCreateAlert(row ? { edit: row } : { sym })
  }
  const canSetAgain = (a) => a.sample || a.type === 'price_alert'
  const openRow = (a) => {
    if (a.sample) setSamples((s) => s.map((x) => (x.id === a.id ? { ...x, read: true } : x)))
    else if (!a.read) markRead(a.id)
    const url = a.sample ? a.href : a.data?.research_url
    if (url) { setOpen(false); navigate(url) }
  }
  const openArmed = (a) => {
    const sym = String(a.sym || '').toUpperCase()
    setOpen(false)
    navigate(`/charts?sym=${encodeURIComponent(sym)}`)
    // Alerts v2 (owner 12-28): the centered edit window, not the chart's old card. A line alert is moved with its line.
    if (followsLine(a)) setAlertSpotlight({ id: a.id, sym })
    else openCreateAlert({ edit: a })
  }


  return (
    <>
      <button
        ref={btnRef}
        type="button"
        className={`${className} ${styles.btn}`}
        aria-label={unchecked ? `Alerts, ${unchecked} new` : 'Alerts'}
        aria-expanded={open}
        aria-haspopup="dialog"
        title="Alerts and notifications"
        data-testid="workspace-bell"
        onClick={() => {
          const r = btnRef.current?.getBoundingClientRect()
          if (r) setPos({ top: r.bottom + 6, right: Math.max(8, window.innerWidth - r.right - 4) })
          if (!open) { markChecked(Date.now()); mutate() }   // opening reads the feed fresh (a click, not a timer)
          setOpen((o) => !o)
        }}
      >
        <span key={wiggle} className={wiggle ? styles.wiggle : styles.still}><BellIcon /></span>
        {unchecked > 0 && <span key={`n${unchecked}`} className={styles.count} data-testid="bell-count">{unchecked > 99 ? '99+' : unchecked}</span>}
      </button>
      {open && createPortal(
        <div
          ref={menuRef}
          className={styles.menu}
          style={{ top: pos.top, right: pos.right }}
          role="dialog"
          aria-label="Alerts and notifications"
          data-testid="workspace-bell-menu"
          onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); setOpen(false); btnRef.current?.focus() } }}
        >
          <div className={styles.head}>
            <span className={styles.title}>Alerts</span>
            <div className={styles.tabs} role="tablist">
              <button type="button" role="tab" aria-selected={tab === 'inbox'} className={tab === 'inbox' ? styles.tabOn : styles.tab} onClick={() => { setTab('inbox'); setChoosing(false) }}>
                Inbox{unread > 0 && <span className={styles.tabN}>{unread}</span>}
              </button>
              <button type="button" role="tab" aria-selected={tab === 'active'} className={tab === 'active' ? styles.tabOn : styles.tab} onClick={() => { setTab('active'); setChoosing(false) }}>
                Active{armed.length > 0 && <span className={styles.tabN}>{armed.length}</span>}
              </button>
            </div>
            {tab === 'inbox' && (
              <button type="button" className={choosing ? styles.iconOn : styles.icon} aria-label="Choose what shows in the Inbox" aria-pressed={choosing}
                title="Choose what shows in the Inbox" data-testid="bell-kinds" onClick={() => setChoosing((c) => !c)}>
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M4 5h16l-6 7.5V19l-4 1.5v-8L4 5z" /></svg>
                {muted.length > 0 && <span className={styles.iconDot} aria-hidden="true" />}
              </button>
            )}
            <button type="button" className={styles.icon} aria-label="Alert settings" title="Alert settings" onClick={() => { setOpen(false); openAlertSettings('templates') }}>
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><path d="M4 7h10M18 7h2M4 17h4M12 17h8" /><circle cx="16" cy="7" r="2" /><circle cx="10" cy="17" r="2" /></svg>
            </button>
          </div>
          <div className={styles.list} role="tabpanel">
            {tab === 'inbox' && choosing && (
              <div className={styles.kinds} data-testid="bell-kinds-panel">
                <div className={styles.kindsHead}>Show in Inbox</div>
                {INBOX_KINDS.map((k) => (
                  <label key={k.id} className={styles.kind}>
                    <input type="checkbox" className={styles.kindBox} checked={!muted.includes(k.id)} onChange={() => toggleKind(k.id)} data-testid={`bell-kind-${k.id}`} />
                    <span className={styles.kindText}><span className={styles.kindLabel}>{k.label}</span><span className={styles.kindHint}>{k.hint}</span></span>
                  </label>
                ))}
                <div className={styles.kindsNote}>Turned off: not listed here, and no pop-up or sound. Phone and browser push have their own switches in Settings.</div>
                <button type="button" className={styles.footBtn} onClick={() => setChoosing(false)}>Done</button>
              </div>
            )}
            {tab === 'inbox' && !choosing && (inbox.length === 0
              ? <div className={styles.empty}>{muted.length ? 'Nothing to show. Some kinds are turned off with the filter above.' : 'Nothing has triggered yet.'}{ALERTS_TEST_TOOLS ? ' Press Test alert below to see what one looks like.' : ''}</div>
              : inbox.map((a) => (
                <div key={a.id} className={styles.rowWrap} data-testid="bell-inbox-row">
                <button type="button" className={styles.row} onClick={() => openRow(a)}>
                  <span className={styles.rowIcon}><BellIcon size={13} /></span>
                  <span className={styles.rowBody}>
                    <span className={a.read ? styles.rowTitle : styles.rowTitleUnread}>{stripMarkdown(a.title)}</span>
                    <span className={styles.rowSub}>{a.sample ? `Sample · ${a.message}` : stripMarkdown(a.message)}</span>
                  </span>
                  <span className={styles.rowSide}>
                    <span className={styles.time}>{relativeTime(a.timestamp)}</span>
                    {!a.read && <span className={styles.dot} aria-label="Unread" />}
                  </span>
                </button>
                <span className={styles.rowActs}>
                  {canSetAgain(a) && (
                    <button type="button" className={styles.actBtn} onClick={() => setAgain(a)} data-testid="bell-row-again">Set again</button>
                  )}
                  {confirmRow === a.id
                    ? <button type="button" className={styles.actAsk} autoFocus onBlur={() => setConfirmRow(null)} onClick={() => deleteRow(a)} data-testid="bell-row-delete-confirm">Delete?</button>
                    : <button type="button" className={styles.actIcon} aria-label="Delete this notification" title="Delete" onClick={() => setConfirmRow(a.id)} data-testid="bell-row-delete">
                        <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg>
                      </button>}
                </span>
                </div>
              )))}
            {tab === 'active' && (armed.length === 0
              ? <div className={styles.empty}>No armed alerts. Right-click a chart and pick Add alert.</div>
              : <>{armedErr && <div className={styles.armedErr} role="alert">{armedErr}</div>}{armed.map((a) => {
                const sym = String(a.sym || '').toUpperCase()
                const sub = [a.paused ? 'Paused' : '', optionTags(a).replace(/^ · /, ''), a.note ? `“${a.note}”` : ''].filter(Boolean).join(' · ')
                return (
                <div key={a.id} className={`${styles.rowWrap}${a.paused ? ' ' + styles.rowPaused : ''}`} data-testid="bell-active-row">
                <button type="button" className={styles.row} onClick={() => openArmed(a)}>
                  <span className={a.paused ? styles.pausedDot : styles.armedDot} title={a.paused ? 'Paused' : 'Waiting'} aria-hidden="true" />
                  <span className={styles.rowSym}>{sym}</span>
                  <span className={styles.rowBody}>
                    <span className={styles.rowTitle}>{isMoveAlert(a) ? moveText(a) : `Crosses ${a.direction === 'below' ? 'below' : 'above'} ${alertPriceText(a.sym, a.target_price, { dollar: false })}`}</span>
                    {sub && <span className={styles.rowSub}>{sub}</span>}
                  </span>
                </button>
                <span className={styles.rowActs}>
                  {!followsLine(a) && <button type="button" className={styles.actBtn} onClick={() => openArmed(a)} data-testid="bell-active-edit">Edit</button>}
                  <button type="button" className={styles.actBtn} disabled={busyArmed === a.id} onClick={() => pauseArmed(a)}
                    aria-label={`${a.paused ? 'Resume' : 'Pause'} the ${sym} alert`} data-testid="bell-active-pause">{a.paused ? 'Resume' : 'Pause'}</button>
                  {confirmRow === `armed-${a.id}`
                    ? <button type="button" className={styles.actAsk} autoFocus onBlur={() => setConfirmRow(null)} onClick={() => deleteArmed(a)} data-testid="bell-active-delete-confirm">Delete?</button>
                    : <button type="button" className={styles.actIcon} aria-label={`Delete the ${sym} alert`} title="Delete" disabled={busyArmed === a.id} onClick={() => setConfirmRow(`armed-${a.id}`)} data-testid="bell-active-delete">
                        <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg>
                      </button>}
                </span>
                </div>
              )})}</>)}
          </div>
          <div className={styles.foot}>
            <button type="button" className={styles.footBtn} onClick={() => { setOpen(false); openCreateAlert() }} data-testid="bell-create-alert">Create alert</button>
            {ALERTS_TEST_TOOLS && <button type="button" className={styles.footBtn} onClick={popSampleAlert} data-testid="test-alert">Test alert</button>}
            <button type="button" className={styles.footGhost} onClick={() => { setOpen(false); openAlertSettings('sounds') }}>Sounds</button>
            <span className={styles.grow} />
            {tab === 'inbox' && unread > 0 && <button type="button" className={styles.footGhost} onClick={markAll}>Mark all read</button>}
            {tab === 'inbox' && inbox.length > 0 && (confirmClear
              ? <button type="button" className={styles.footAsk} autoFocus onBlur={() => setConfirmClear(false)} onClick={() => clearAll(Date.now())} data-testid="bell-clear-confirm">Clear all?</button>
              : <button type="button" className={styles.footGhost} onClick={() => setConfirmClear(true)} data-testid="bell-clear">Clear all</button>)}
          </div>
        </div>,
        document.body,
      )}
    </>
  )
}
