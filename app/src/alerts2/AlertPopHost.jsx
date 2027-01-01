// app/src/alerts2/AlertPopHost.jsx — Alerts v2: the center alert, on every page.
//
// A small card in the middle of the screen when an alert goes off (TC2000's alert window, in Signature style).
// Two sources: the bell feed (GET /api/alerts, the SAME SWR key AlertBell reads, so one request serves both) and
// `popAlert()` (the Test alert button). Several at once stack into one card ("2 more").
//
// ⛔ The feed's first answer is silent (a page load never replays old alerts), and a change of member resets that,
// exactly as AlertBell does. A QUIET row (an expired alert's notice) never pops. An answer the server could not give is an
// error, never an empty feed (utils/jsonFetcher.js, in every reader of this key): after one, every row there would be new.
//
// ⭐ (2026-12-31) A page that reloaded ITSELF (lib/quietReload.js) is no page the member loaded: it goes on where the page before it
// stood (lib/ownReload.js). A hidden page asks for no alerts, so what went off since its last look is in the new page's first
// answer: silent, it would never pop and never ring. It waits until the member is back and is shown then, as without the reload.
// (And until the member's settings are here: by the defaults, a group that is turned off would pop, and ring in the quiet hours.)
import { useContext, useEffect, useRef, useState, useCallback } from 'react'
import { useNavigate, useLocation } from 'react-router-dom'
import useSWR from 'swr'
import { AuthContext } from '../context/AuthContext'
import { POP_EVENT, popFromFeedRow } from './popBus'
import useAlertSettings, { inQuietHours, soundFor } from './alertSettings'
import { templateOf } from './alertTemplates'
import { playSound, NO_SOUND } from './alertSounds'
import { claimRing } from './ringClaim'
import { menusOfPage } from '../components/chart/menusOf'
import { isMutedRow } from './inboxKinds'
import { isAppVisible, onDeskHiddenChange } from '../lib/deskVisibility'
import { alertsSeenBefore, forgetSeenBefore, keepAlertsSeen } from '../lib/ownReload'
import jsonFetcher from '../utils/jsonFetcher'
import styles from './AlertPop.module.css'

export default function AlertPopHost() {
  const auth = useContext(AuthContext)
  const userId = auth?.user?.id ?? null
  const navigate = useNavigate()
  const location = useLocation()
  const { settings, soundOn, defaultSound, loading } = useAlertSettings()
  const settingsRef = useRef({ settings, soundOn, defaultSound })
  useEffect(() => { settingsRef.current = { settings, soundOn, defaultSound } }, [settings, soundOn, defaultSound])
  const pathRef = useRef(location.pathname)
  useEffect(() => { pathRef.current = location.pathname }, [location.pathname])

  const [queue, setQueue] = useState([])
  const [toast, setToast] = useState('')
  const [hover, setHover] = useState(false)
  const current = queue[0] || null

  // One decision per alert: does it pop, and what does it play?
  const take = useCallback((a) => {
    const { settings: s, soundOn: on, defaultSound: def } = settingsRef.current
    const tpl = a.alertId || a.templateId ? templateOf(s, { id: a.alertId, template_id: a.templateId }) : null
    const quiet = !a.sample && inQuietHours(s)
    const pageOk = s.popupWhere === 'everywhere' || (s.popupWhere === 'charts' && String(pathRef.current || '').startsWith('/charts'))
    const pops = a.sample || (!quiet && pageOk && s.popupWhere !== 'off' && (!tpl || tpl.popup !== false))
    const key = soundFor(s, { template: tpl, direction: a.direction }, def)
    // ⛔ ONE RING PER ALERT ACROSS TABS (the old bell's rule, kept when v1 left): every open tab and desktop-app tab
    // polls the same feed, so only the tab that claims the row plays it. A sample is this tab's own.
    if (on && !quiet && key !== NO_SOUND) {
      if (a.sample || a.feedId == null) playSound(key, s.volume)
      else claimRing(a.feedId).then((mine) => { if (mine) playSound(key, s.volume) })
    }
    if (pops) setQueue((q) => (q.some((x) => x.id === a.id) ? q : [...q, { ...a, template: tpl ? tpl.name : null }]))
  }, [])

  useEffect(() => {
    const onPop = (e) => { if (e.detail) take(e.detail) }
    window.addEventListener(POP_EVENT, onPop)
    return () => window.removeEventListener(POP_EVENT, onPop)
  }, [take])

  // The bell feed: new, unread, not-quiet rows pop.
  const { data: feed, mutate } = useSWR(userId ? ['/api/alerts?limit=20', userId] : null, ([url]) => jsonFetcher(url), { refreshInterval: 60000 })
  const seenRef = useRef(null)
  const missedRef = useRef(new Set())  // from around this page's own reload, not shown yet (ids)
  const whoRef = useRef(userId)
  const show = useCallback((rows) => {
    // A group the member turned off in the bell's Show in Inbox neither pops nor plays.
    const muted = settingsRef.current.settings.inboxMuted
    const fresh = rows.filter((r) => !r.read && !r.data?.quiet && !isMutedRow(muted, r))
    fresh.slice(0, 3).reverse().forEach((r) => take(popFromFeedRow(r)))
  }, [take])
  // for the page after this one: the rows seen, without those that still wait (it may reload itself again before the member is back)
  const keep = useCallback(() => {
    keepAlertsSeen(whoRef.current, [...seenRef.current].filter((id) => !missedRef.current.has(id)))
  }, [])
  useEffect(() => {
    if (whoRef.current !== userId) {
      if (whoRef.current) forgetSeenBefore()      // (before the bell looks: its effect comes after this one)
      whoRef.current = userId; seenRef.current = null; missedRef.current = new Set()
    }
    if (!userId || !Array.isArray(feed)) return
    const first = seenRef.current === null
    const before = first ? alertsSeenBefore(userId) : seenRef.current
    const rows = before ? feed.filter((r) => !before.has(r.id)) : []
    seenRef.current = new Set(feed.map((r) => r.id))
    if (first) missedRef.current = new Set(rows.map((r) => r.id))
    else show(rows)
    keep()
  }, [feed, userId, show, keep])
  useEffect(() => {
    const back = () => {
      const missed = missedRef.current
      if (!missed.size || loading || !isAppVisible()) return
      missedRef.current = new Set()
      keep()
      // asked once more: one of them may have been dismissed on another device meanwhile (no answer: the rows it has)
      mutate().then((rows) => show((rows || []).filter((r) => missed.has(r.id))))
    }
    back()
    document.addEventListener('visibilitychange', back)
    const off = onDeskHiddenChange(back)
    return () => { document.removeEventListener('visibilitychange', back); off() }
  }, [feed, mutate, show, keep, loading])

  const next = useCallback(() => setQueue((q) => q.slice(1)), [])
  const toastTimer = useRef(null)
  const say = useCallback((msg) => {
    setToast(msg)
    clearTimeout(toastTimer.current)
    toastTimer.current = setTimeout(() => setToast(''), 2200)
  }, [])
  useEffect(() => () => clearTimeout(toastTimer.current), [])

  // Auto-hide (paused while the pointer is on the card).
  useEffect(() => {
    const secs = Number(settings.popupHide) || 0
    if (!current || hover || !secs) return undefined
    const t = setTimeout(next, secs * 1000)
    return () => clearTimeout(t)
  }, [current, hover, settings.popupHide, next])

  const markRead = (a) => {
    if (a.feedId != null) fetch(`/api/alerts/${a.feedId}/read`, { method: 'POST', credentials: 'same-origin' }).catch(() => { /* the bell still lists it unread */ })
  }
  const openChart = () => {
    const a = current; if (!a) return
    markRead(a); next()
    if (a.href) navigate(a.href)
  }
  const dismiss = () => { if (current) markRead(current); next() }
  const snooze = () => { next(); say('Snoozed for 15 minutes (sample)') }

  if (!current && !toast) return null
  const more = queue.length - 1
  return (
    <>
      {current && (
        <div
          className={styles.card}
          data-menus={menusOfPage()}
          role="alertdialog"
          aria-label={`Alert: ${current.sym} ${current.what}`}
          data-testid="alert-pop"
          onMouseEnter={() => setHover(true)}
          onMouseLeave={() => setHover(false)}
          onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); dismiss() } }}
        >
          <div className={styles.top}>
            <svg className={styles.bell} width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><path d="M6 8a6 6 0 1 1 12 0c0 7 3 9 3 9H3s3-2 3-9" /><path d="M10.3 21a1.94 1.94 0 0 0 3.4 0" /></svg>
            <span className={styles.kind}>{current.kind}{current.sample ? ' · sample' : ''}{current.template ? ` · ${current.template}` : ''}</span>
            {more > 0 && <span className={styles.more}>{more} more</span>}
            <button type="button" className={styles.x} aria-label="Close" onClick={dismiss} autoFocus>
              <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18" /></svg>
            </button>
          </div>
          <div className={styles.line}>
            {current.sym && <span className={styles.sym}>{current.sym}</span>}
            <span className={current.tone === 'up' ? styles.up : current.tone === 'down' ? styles.down : styles.what}>{current.what}</span>
          </div>
          {current.note && <div className={styles.note}>{current.note}</div>}
          <div className={styles.actions}>
            {current.href && <button type="button" className={styles.primary} onClick={openChart}>Open chart</button>}
            {current.sample && <button type="button" className={styles.btn} onClick={snooze}>Snooze</button>}
            <button type="button" className={styles.ghost} onClick={dismiss}>Dismiss</button>
          </div>
        </div>
      )}
      {toast && <div className={styles.toast} data-menus={menusOfPage()} role="status">{toast}</div>}
    </>
  )
}
