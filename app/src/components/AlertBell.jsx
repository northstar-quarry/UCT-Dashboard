// app/src/components/AlertBell.jsx — Notification bell with dropdown + sound + browser push
//
// ⚠️ THIS COMPONENT MAKES THE DEVICE CHIME AND RAISES AN OS NOTIFICATION. That
// is the user-visible face of the 2026-08-06 alert-feed leak: while /api/alerts
// was one unauthenticated global list, any member's alert could ding any other
// member's phone. Two things keep that impossible now:
//   1. the server scopes the feed (see api/services/alerts.py) — the payload
//      only ever holds the caller's own alerts plus market-wide broadcasts;
//   2. this component keys its "what's new" bookkeeping to the SIGNED-IN
//      IDENTITY, and does not poll at all when nobody is signed in. Without (2)
//      a sign-out → sign-in on the same tab would carry the previous member's
//      seen-id set into the next member's session and chime on their first poll.
import { useState, useRef, useEffect, useContext } from 'react'
import { useNavigate, useLocation } from 'react-router-dom'
import useSWR from 'swr'
import { safeInternalPath } from '../utils/safeInternalPath'
import { hubLinkHere } from '../lib/hubLink'
import { ALERTS_PATH } from '../pages/alertsCenterPath'
import { showBrowserNotification, requestNotificationPermission } from '../utils/alertSound'
// One age style everywhere, "5m ago" (lib/presentation/relativeTime; not utils/timeAgo, which brings marketTime
// onto the first open with it).
import { relativeTime as timeAgo } from '../lib/presentation/relativeTime'
import { AuthContext } from '../context/AuthContext'
import UIcon from './ui/UIcon'
import { renderInlineMarkdown, stripMarkdown } from '../lib/inlineMarkdown'
import styles from './AlertBell.module.css'
import { sectionFetcher } from './research/sections/sectionFetch'
import { hasNativeCapability, setAppBadge } from '../lib/nativeBridge'
import { showDesktopNotification } from '../lib/desktopBridge'
import useAlertVoice, { pollWhileHidden } from '../hooks/useAlertVoice'
import { alertsSeenBefore } from '../lib/ownReload'
import jsonFetcher from '../utils/jsonFetcher'
import { QUICK_ACTION_OPEN_ALERTS } from '../lib/quickActionsEntry'
// The member's Inbox choices (owner 12-29): this bell lists what the workspace bell lists. Show in Inbox (inboxMuted),
// a deleted row (inboxHidden) and Clear all (inboxClearedAt) are one setting on every device, in either bell.
import { useAlertCenterSettings } from '../alerts2/alertSettings'
import { INBOX_KINDS, isMutedRow } from '../alerts2/inboxKinds'

// `credentials: 'same-origin'` is the browser default, stated explicitly
// because the session cookie is now load-bearing: without it every request is
// a 401. A 401/403 resolves to an empty feed, never to a stale one.
const fetcher = url =>
  fetch(url, { credentials: 'same-origin' }).then(r => (r.ok ? r.json() : []))

// 🔴 THE ALERT THAT REACHED NOBODY. `GET /api/indicator-alerts/delivery-health`
// serves the fires whose delivery failed on at least one channel — the read that
// existed in `alert_fired_log` for a whole phase with no route and then no
// consumer. It is rendered HERE, in the bell, because the bell is where a member
// looks for what they were told, and a missing alert is a fact about that list.
//
// ⚠️ A FAILED FETCH IS AN ERROR, NOT "NOTHING TO REPORT" (TERM-033). The fetcher
// THROWS (sectionFetcher: non-2xx, network, deadline, one warm retry), so SWR keeps
// the last good answer through a failed refresh and populates `error` on a failed
// first read. The bell's job is still the feed: this secondary read never takes the
// notification list down. It renders one line saying the delivery check could not
// be made, with a Retry, so "no failures" and "could not ask" no longer look alike.
// (`credentials: 'same-origin'` is the fetch default, so the session cookie still
// travels.) A 402 reads as an absent answer.
const deliveryFetcher = url =>
  sectionFetcher(url).then(b => (b && typeof b === 'object' && !b.paywalled ? b : null))

// (UX audit 2026-12-27, finding 2) A delivery that failed is news for a week, not for ever: the panel pinned "SPY
// failed on email · 35d ago" above everything, a month later. A fire older than FAILURE_SHOW_DAYS leaves the banner
// and the bell's dot (the server's read is unchanged). A row with no readable time stays: never hidden on a guess.
export const FAILURE_SHOW_DAYS = 7
export function recentFailures(failures, now = Date.now()) {
  const floor = now - FAILURE_SHOW_DAYS * 86400000
  return failures.filter((f) => {
    const t = Number(f && f.fired_at)
    return !(t > 0) || (t < 1e12 ? t * 1000 : t) >= floor     // unix seconds or ms, as the server sends either
  })
}

/** Which channels a fire FAILED on — from the server's own per-channel map.
 *
 *  ⛔ THE STATUS STRINGS ARE THE SERVER'S (`api/services/alerts.py`), and this
 *  reads them rather than re-deriving a verdict. 'skipped' is NOT a failure:
 *  an unset Discord webhook and a member with no address on file are both
 *  skipped, and painting them red would send somebody hunting an outage that
 *  does not exist. */
export function failedChannelsOf(fire) {
  const map = fire && fire.delivery_channels
  if (!map || typeof map !== 'object') return []
  return Object.keys(map).filter(k => map[k] === 'failed').sort()
}

const TYPE_ICONS = {
  regime_change: 'refresh',
  stop_hit: 'warning',
  scanner_match: 'screener',
  ep_resolved: 'check',
  exposure_shift: 'breadth',
  price_alert: 'bell',
  // Filing watch. The key is the alert's `type`, which is the `source` string
  // `deliver_alert_payload` passes straight through as `add_alert`'s first
  // positional argument — `document_arrival.py` sends source="document_arrival".
  // Without this entry every filing-watch row fell back to the generic bell, so
  // a new 10-K looked identical to a price alert in the member's list.
  document_arrival: 'document',
  // Trade Exchange News alerts (S7 news-match, source="news_match"; dark).
  news_match: 'wire',
  // H8: the nightly re-check of a saved indicator found values that moved (`definition_recheck.py`).
  indicator_recheck: 'refresh',
  // G15: the nightly "find more like this" scan found symbols where a marked signal fired (`definition_find_more.py`).
  indicator_find_more: 'search',
}

const SEV_CLASS = {
  critical: 'sevCritical',
  warning: 'sevWarning',
}

// timeAgo extracted to ../utils/timeAgo.js for reuse across MoversSidebar
// + EarningsModal. The bell writes the one age style, lib/presentation/relativeTime ("5m ago").

export default function AlertBell() {
  // Read the context directly rather than via useAuth() so an isolated render
  // with no AuthProvider (component tests) degrades to "signed out" instead of
  // throwing. Signed out = no poll = no feed = no sound.
  const auth = useContext(AuthContext)
  const userId = auth?.user?.id ?? null
  const navigate = useNavigate()
  // Lane Y4: a catalyst / news / filing alert's `/today?hub=SYM` opens the hub over the page the member is on
  // (lib/hubLink.js). A ref, so a browser notification clicked later uses the page they are on THEN.
  const location = useLocation()
  const hereRef = useRef(location)
  hereRef.current = location

  // The SWR key carries the identity. Two consequences, both deliberate:
  // a null key means SWR does not fetch at all while signed out, and a
  // different member gets a different cache entry rather than inheriting the
  // previous one's rows.
  // The desktop app (0.1.22+, capability `alert-notify`) shows alert notifications itself and keeps running in the tray,
  // so ONE of its tabs (the Web Locks "voice", hooks/useAlertVoice.js) keeps reading the bell while the desk is hidden
  // or minimized: without it SWR stops every poll while hidden (lib/deskVisibility.js) and an alert waited for the
  // member to come back. Phones get the same alerts by push (api/services/app_push.py); a browser by Web Push.
  const shellNotifies = hasNativeCapability('alert-notify')
  const voice = useAlertVoice(shellNotifies && !!userId)
  const { data: alerts, mutate } = useSWR(
    userId ? ['/api/alerts?limit=20', userId] : null,
    ([url]) => jsonFetcher(url),      // an error is no empty feed: the center alert reads this very entry
    { refreshInterval: 60000, refreshWhenHidden: pollWhileHidden(shellNotifies, voice) },
  )
  // Same identity key discipline as the feed above: no poll while signed out,
  // and one member's delivery failures never sit in another's cache entry.
  const { data: delivery, error: deliveryError, mutate: retryDelivery } = useSWR(
    userId ? ['/api/indicator-alerts/delivery-health?limit=10', userId] : null,
    ([url]) => deliveryFetcher(url),
    { refreshInterval: 120000 },
  )

  const [open, setOpen] = useState(false)
  // App defect D12 (2026-12-19): the empty panel said "No alerts yet" to a member watching three price alerts. The
  // panel lists what FIRED; while it is open it also reads how many are being watched (the chart menus' key, so one
  // request between them), and the empty line says both. Read only while open: no poll for a closed bell.
  const { data: watching } = useSWR(open && userId ? '/api/watchlist-alerts' : null, (url) => fetcher(url))
  const watchingCount = Array.isArray(watching) ? watching.filter((w) => w && w.is_active).length : 0
  const ref = useRef(null)
  const prevIdsRef = useRef(new Set())
  const initialLoadRef = useRef(true)
  const identityRef = useRef(userId)

  const { settings: inboxPrefs, save: saveInboxPrefs } = useAlertCenterSettings()
  const muted = inboxPrefs.inboxMuted
  const hiddenIds = new Set(inboxPrefs.inboxHidden)
  const stampOf = (a) => { const v = Date.parse(a?.timestamp); return Number.isFinite(v) ? v : 0 }
  const [choosing, setChoosing] = useState(false)
  const toggleKind = (id) => saveInboxPrefs({ inboxMuted: muted.includes(id) ? muted.filter((x) => x !== id) : [...muted, id] })
  // A row turned off, deleted or cleared is not listed, not counted (the badge) and never notifies from this tab.
  const items = userId && Array.isArray(alerts)
    ? alerts.filter((a) => !hiddenIds.has(String(a.id)) && (!inboxPrefs.inboxClearedAt || stampOf(a) > inboxPrefs.inboxClearedAt) && !isMutedRow(muted, a))
    : []
  const unreadCount = items.filter(a => !a.read).length

  // ⛔ THE LIST IS THE AUTHORITY, NOT THE COUNT. The server serves both a
  // `health.trouble` total and the failing rows; rendering the total beside a
  // list built from the rows would be two answers to one question, and the
  // header would say "2" over one row the first time the limit clipped it.
  const failures = userId && Array.isArray(delivery?.failures) ? recentFailures(delivery.failures) : []
  // A failed delivery check with no earlier answer to stand on. Once an answer has
  // landed, SWR keeps it through a failed refresh and this stays false.
  const deliveryUnknown = Boolean(userId && deliveryError && delivery === undefined)

  // A change of signed-in identity resets the "already seen" bookkeeping, so
  // the next member's first poll is treated as a first load (silent) instead of
  // as a burst of brand-new alerts.
  //
  // ⛔ THIS IS THE ONLY MECHANISM — deliberately not belt-and-braces. An
  // earlier version also early-returned from the detector below while the
  // identities disagreed, and that second guard made deleting THIS one a
  // silent no-op: the component went permanently mute instead of chiming, so
  // the mutation "identity reset removed" survived its own test. One
  // mechanism, one gate, one thing a test can kill.
  //
  // React runs effects in declaration order, so this lands before the detector
  // on the render where the identity flips.
  useEffect(() => {
    if (identityRef.current !== userId) {
      identityRef.current = userId
      prevIdsRef.current = new Set()
      initialLoadRef.current = true
    }
  }, [userId])

  // Detect new alerts → play sound + browser notification
  useEffect(() => {
    if (!userId) return
    if (!items.length) return
    const currentIds = new Set(items.map(a => a.id))

    // The first load counts as seen (don't ding on page refresh). Only in the desktop app, where a notice waits in Windows for a member
    // who is away, does a page that reloaded ITSELF go on from the rows the page before it had seen (lib/ownReload.js). ⛔ Never in a browser:
    // a hidden tab would bring hours-old alerts as system notifications at its reload; there the center alert shows them on the return.
    if (initialLoadRef.current) {
      initialLoadRef.current = false
      prevIdsRef.current = (shellNotifies && alertsSeenBefore(userId)) || currentIds
    }

    // Find alerts that are new (not in previous set) AND unread. A QUIET row (an expired alert's notice, Lane R1) is
    // listed and counted but never chimes or pops a notification: the server sends it no push either.
    const newAlerts = items.filter(a => !prevIdsRef.current.has(a.id) && !a.read && !a.data?.quiet)
    prevIdsRef.current = currentIds

    if (newAlerts.length > 0) {
      const batch = newAlerts.slice(0, 3)
      if (shellNotifies) {
        // The desktop shell shows each alert once, whichever tab asks first, and a click brings the app forward (from
        // the tray too) and routes THIS page (onNativeRoute). The chime follows the notification: a tab whose alerts
        // the shell had already shown stays quiet, so several open tabs never ring the same alert twice.
        void Promise.all(batch.map((a) => {
          const path = safeInternalPath(a.data?.research_url, window.location.origin)
          const n = { title: stripMarkdown(a.title), body: stripMarkdown(a.message), tag: a.id != null ? `uct-alert-${a.id}` : undefined }
          // `actions`: the server's buttons for this row (View chart / Dismiss / Snooze 1 hour, as on the phones);
          // the shell draws and runs them (capability `notification-actions`), an older one ignores them.
          return showDesktopNotification({ ...n, path: path ? hubLinkHere(path, hereRef.current) : null, actions: a.actions }).then((shown) => {
            if (shown === null) showBrowserNotification(n.title, n.body, undefined, { tag: n.tag, onClick: path ? () => navigate(hubLinkHere(path, hereRef.current)) : undefined })
            return shown
          })
        }))
        // (the sound is the center alert's: alerts2/AlertPopHost plays it by the member's templates and quiet hours)
        return
      }

      // The sound: the center alert (alerts2/AlertPopHost) plays it, by the member's templates and quiet hours.

      // Show browser notification for each new alert (max 3)
      batch.forEach(a => {
        // Click-through: in-app router navigate (never a hard reload, which
        // would close pop-outs). No usable URL => focus only.
        const path = safeInternalPath(a.data?.research_url, window.location.origin)
        showBrowserNotification(stripMarkdown(a.title), stripMarkdown(a.message), undefined, {
          tag: a.id != null ? `uct-alert-${a.id}` : undefined,
          onClick: path ? () => navigate(hubLinkHere(path, hereRef.current)) : undefined,
        })
      })
    }
  }, [items, userId])

  // The phone app's icon badge IS this count (owner decision D4, 2026-12-20; the desktop app's taskbar badge too, from
  // 0.1.22, kept current while hidden by the voice tab's poll above): APNs puts it there with each alert
  // (api/services/app_push.py, the same 20-row window), and the bell keeps it current, so reading the alerts here
  // (one, or "Mark all read") clears it. Only from a real answer (`alerts` loaded), never from the empty first render;
  // only when it changed (the effect's deps). A no-op in a browser and on Android (no badge capability: the launcher dot).
  const badgeReady = !!userId && Array.isArray(alerts)
  useEffect(() => { if (badgeReady) setAppBadge(unreadCount) }, [badgeReady, unreadCount])

  // The phone app's "Alerts" quick action (lib/quickActions.js, dispatched by NativeRouteListener): open the list.
  useEffect(() => {
    const openList = () => setOpen(true)
    window.addEventListener(QUICK_ACTION_OPEN_ALERTS, openList)
    return () => window.removeEventListener(QUICK_ACTION_OPEN_ALERTS, openList)
  }, [])

  // Close on outside click
  useEffect(() => {
    function handler(e) {
      if (ref.current && !ref.current.contains(e.target)) setOpen(false)
    }
    if (open) document.addEventListener('mousedown', handler)
    return () => document.removeEventListener('mousedown', handler)
  }, [open])

  async function markAllRead() {
    await fetch('/api/alerts/read-all', { method: 'POST', credentials: 'same-origin' })
    mutate()
  }

  async function markRead(id) {
    await fetch(`/api/alerts/${id}/read`, { method: 'POST', credentials: 'same-origin' })
    mutate()
  }

  // S7 first slice (owner authorization, 2026-09-03): deep-link into the
  // existing research surface when an alert's own data names one — additive,
  // no new component. Alerts with no research_url keep today's mark-read-only
  // behavior unchanged.
  function handleItemClick(a) {
    if (!a.read) markRead(a.id)
    const url = a.data?.research_url
    if (url) {
      setOpen(false)
      navigate(hubLinkHere(url, location))
    }
  }

  function handleBellClick() {
    setOpen(o => !o)
    // Request notification permission on first bell click
    if (typeof Notification !== 'undefined' && Notification.permission === 'default') {
      requestNotificationPermission()
    }
  }

  return (
    <div className={styles.wrap} ref={ref}>
      <button
        className={styles.bell}
        onClick={handleBellClick}
        title={failures.length > 0 ? 'Notifications — one or more alerts could not be delivered' : 'Notifications'}
        aria-label="Notifications"
      >
        <span className={styles.bellIcon}><UIcon name="bell" size={18} /></span>
        {unreadCount > 0 && <span className={styles.badge} aria-live="polite">{unreadCount > 9 ? '9+' : unreadCount}</span>}
        {failures.length > 0 && <span className={styles.troubleDot} aria-hidden="true" />}
      </button>

      {open && (
        <div className={styles.dropdown}>
          <div className={styles.header}>
            <span className={styles.headerTitle}>Notifications</span>
            <span className={styles.headerActions}>
              <button type="button" className={styles.markAll} aria-pressed={choosing} data-testid="alertbell-kinds"
                title="Choose what shows here" onClick={() => setChoosing((c) => !c)}>
                {choosing ? 'Done' : 'Filter'}{!choosing && muted.length > 0 && <span className={styles.filterDot} aria-hidden="true" />}
              </button>
              {unreadCount > 0 && (
                <button className={styles.markAll} onClick={markAllRead}>Mark all read</button>
              )}
              {/* X7: every price and indicator alert, armed or gone off, at its own URL (pages/AlertsCenter.jsx). This panel
                  is the NOTIFICATION feed; "My alerts" is what the member set (UX audit 2026-12-27: one word per thing). */}
              <button type="button" className={styles.markAll} onClick={() => { setOpen(false); navigate(ALERTS_PATH) }}>
                My alerts
              </button>
            </span>
          </div>

          {choosing && (
            <div className={styles.kinds} data-testid="alertbell-kinds-panel">
              <div className={styles.kindsHead}>Show here</div>
              {INBOX_KINDS.map((k) => (
                <label key={k.id} className={styles.kind}>
                  <input type="checkbox" checked={!muted.includes(k.id)} onChange={() => toggleKind(k.id)} data-testid={`alertbell-kind-${k.id}`} />
                  <span className={styles.kindText}><span className={styles.kindLabel}>{k.label}</span><span className={styles.kindHint}>{k.hint}</span></span>
                </label>
              ))}
              <div className={styles.kindsNote}>Turned off: not listed here, and no pop-up or sound. Phone and browser push have their own switches in Settings.</div>
            </div>
          )}

          {/* 🔴 THE ALERTS THAT DID NOT REACH YOU. Rendered ABOVE the feed on
              purpose: it is a statement about what is MISSING from the list
              below, and underneath it would be read as one more notification. */}
          {failures.length > 0 && (
            <div className={styles.trouble} role="status">
              <div className={styles.troubleHead}>
                <UIcon name="warning" size={13} gold={false} />
                <span>Not delivered everywhere</span>
              </div>
              {failures.map(f => {
                const bad = failedChannelsOf(f)
                return (
                  <div key={f.id} className={styles.troubleRow}>
                    <span className={styles.troubleSym}>{f.sym}</span>
                    <span className={styles.troubleWhat}>
                      {bad.length > 0
                        ? `failed on ${bad.join(', ')}`
                        : 'was not delivered'}
                    </span>
                    <span className={styles.itemTime}>{timeAgo(f.fired_at)}</span>
                  </div>
                )
              })}
            </div>
          )}

          {deliveryUnknown && (
            <div className={styles.deliveryUnknown} role="status">
              <UIcon name="warning" size={13} gold={false} />
              <span>Could not check whether your alerts were delivered.</span>
              <button type="button" className={styles.markAll} onClick={() => retryDelivery()}>Retry</button>
            </div>
          )}

          {!choosing && items.length === 0 && failures.length === 0 && (
            <div className={styles.empty}>
              {muted.length > 0 ? 'Nothing to show. Some kinds are turned off with Filter above.' : watchingCount > 0
                ? `Nothing has fired yet. Watching ${watchingCount} price alert${watchingCount === 1 ? '' : 's'}.`
                : 'No notifications yet'}
            </div>
          )}

          <div className={styles.list}>
            {!choosing && items.map(a => (
              <div
                key={a.id}
                data-panel-row
                className={`${styles.item} ${!a.read ? styles.unread : ''} ${styles[SEV_CLASS[a.severity]] || ''} ${a.data?.research_url ? styles.itemLinked : ''}`}
                onClick={() => handleItemClick(a)}
                // Seam 5: a bare `<div onClick>` was keyboard-inaccessible —
                // a member who cannot use a mouse could not open ANY
                // notification, including the already-live S7 document-
                // arrival rows. `role="button"` + `tabIndex` + Enter/Space
                // give it real interactive semantics, matching the same
                // `handleItemClick` the mouse path already calls.
                role="button"
                tabIndex={0}
                aria-label={`${stripMarkdown(a.title)}${a.message ? `. ${stripMarkdown(a.message)}` : ''}${!a.read ? '. Unread' : ''}`}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault()  // Space must not also scroll the page
                    handleItemClick(a)
                  }
                }}
              >
                <span className={styles.itemIcon}><UIcon name={TYPE_ICONS[a.type] || 'bell'} size={16} gold={false} /></span>
                <div className={styles.itemBody}>
                  {/* the server writes these as markdown: render it, never show raw `**` (mobile UX audit problem 6) */}
                  <div className={styles.itemTitle}>{renderInlineMarkdown(a.title)}</div>
                  <div className={styles.itemMsg}>{renderInlineMarkdown(a.message)}</div>
                </div>
                <span className={styles.itemSide}>
                  <span className={styles.itemTime}>{timeAgo(a.timestamp)}</span>
                  {!a.read && <span className={styles.dot} aria-hidden="true" />}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  )
}
