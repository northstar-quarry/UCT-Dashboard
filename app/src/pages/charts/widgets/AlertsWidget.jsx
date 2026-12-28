/**
 * Alerts widget — a standalone price-alert command center.
 *
 * NOT linked to any chart / color group: it always lists ALL of the user's price
 * alerts (the same `watchlist_alerts` that power the bell + email/Discord), no
 * matter what the neighboring widgets are showing. Add an alert for ANY ticker
 * from the box at the top; each active alert shows when it was created and a live
 * "Price above / below" status vs its level. Recently-triggered alerts list below.
 *
 * ⭐ Lane R1 (2026-12-22): every alert kind the phone sheet has. The quick-add takes Price or "% move today", Goes off
 * (once / every time) and Expires, in the phone's words (lib/alertKinds.js); the list reads the full key
 * (`include_moves=true`) and says each alert's options; an armed alert's pencil opens it in the chart's alert card
 * (AlertSpotlightCard), which edits level, side, once / every time and expiry.
 *
 * Appearance (canvas + text color + text size) is a per-widget ⚙ blob persisted
 * like the other widget settings; a widget with NO explicit look follows the app
 * theme (light → white canvas + dark text, OLED → black canvas + light text).
 */
import { useDockedSettingsState } from '../density/widgetDock'
import { useCallback, useMemo, useRef, useState } from 'react'
import useSWR, { mutate as swrMutate } from 'swr'
import { alertRefusal } from '../../../lib/priceAlert'
import { alertPriceText } from '../../../lib/alertPrice'
import { createPriceAlert } from '../../../hooks/useWatchlistAlerts'
import {
  PCT_MOVE, alertState, expiredOn, followsLine, isMoveAlert, levelOk, moveText, newAlertBody, optionTags, renewBody,
} from '../../../lib/alertKinds'
import { deletePriceAlert, setPriceAlertPaused } from '../../../hooks/priceAlertEdits'
import {
  useIndicatorAlerts, useIndicatorAlertCatalog, deleteIndicatorAlert, toggleIndicatorAlert, snoozeIndicatorAlert, alertsKey as indicatorAlertsKey,
} from '../../../hooks/useIndicatorAlerts'
import { plotsByAddress, indicatorAlertText } from '../../../lib/indicatorAlertLabels'
import { setAlertSpotlight } from '../../../lib/alertSpotlight'
import AlertOptionSelects from '../AlertOptionSelects'
import { useWorkspace } from '../WorkspaceContext'
import { useAuth } from '../../../context/AuthContext'
import usePreferences from '../../../hooks/usePreferences'
// (2026-12-02) a keyed reader (hooks/usePreferences `keys`): this renders again only when one of these changes, not on
// every save of any preference (the board saves its layout and linked tickers while the member works)
const PREF_KEYS = ['theme']
import usePlacedTheme from '../../../hooks/usePlacedTheme'
import useLivePrices from '../../../hooks/useLivePrices'
import { menuThemeVars } from '../../../utils/dividerColor'
import { sendCaptureToJournal } from '../../journal-2-0/lib/sendToJournal'
import { useWidgetDoor } from '../widgetDoors'
import { useJournalToast, JournalToast } from '../../journal-2-0/lib/useJournalToast'
import CaptureMenu from '../../journal-2-0/components/CaptureMenu'
import UIcon from '../../../components/ui/UIcon'
import NewsSettingsPanel from './NewsSettingsPanel'
import { alertsWidgetStyleVars, ALERTS_TEXT_SIZES } from './alertsWidgetSettings'
import { useUctHeaderScale, headerScaleFor, useUctHeaderSlotAlways } from '../uctHeaderSlot'
import { createPortal } from 'react-dom'
import { ALERTS_URL, levelNow, alertsCaptureSettings, alertPriceOf, buildAlertsCapture } from './captures/alertsCapture'
import styles from './AlertsWidget.module.css'
import Input from '../../../components/ui/Input'
import UctCtrlPortal from '../UctCtrlPortal'  // owner 11-14: the ⚙ goes top-right on the board
import { ALERTS_V2, ALERTS_TEST_TOOLS } from '../../../alerts2/flag'
import { popSampleAlert, openAlertSettings, popAlert, openCreateAlert, openBell } from '../../../alerts2/popBus'
import { SAMPLE_PRICES, samplePriceFor } from '../../../alerts2/samplePrices'
import useAlertSettings from '../../../alerts2/alertSettings'
import { templateById, templateOf, rememberTemplate } from '../../../alerts2/alertTemplates'
import CompanyLogo from '../../../components/CompanyLogo'

const fetcher = url => fetch(url).then(r => (r.ok ? r.json() : []))

// Short "Aug 6" from an ISO/epoch timestamp; '' if unparseable.
function fmtDate(ts) {
  if (!ts) return ''
  const d = new Date(typeof ts === 'number' ? ts : String(ts))
  if (Number.isNaN(d.getTime())) return ''
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
}

// The alert's level right now (levelNow) lives in captures/alertsCapture.js, beside the builder the
// Notebook's /alerts insert shares with this widget's Send to Journal.

export default function AlertsWidget({
  color, opts, onOptsChange,
  // Frozen-embed mode (journal host): frozenAlerts is the captured list —
  // each row carries levelAtCapture/priceAtCapture so the badges read the
  // CAPTURED state, never the ambient clock or live prices. readOnly strips
  // the quick-add (a real POST), row delete (a real DELETE), and the gear.
  frozenAlerts = null, readOnly = false, journalDoor = true,
}) {
  const { user } = useAuth()
  // One-directional link: clicking an alert row PUBLISHES its symbol to this
  // widget's color group (→ any chart on the same group jumps to it). We never
  // READ the group here, so scanning tickers on the chart never touches the list.
  const { setGroupSym } = useWorkspace() || {}
  const goToSym = useCallback((sym) => {
    if (sym && setGroupSym) setGroupSym(color, sym.toUpperCase())
  }, [setGroupSym, color])

  // ── Appearance settings (⚙) — mirrors the News widget ──
  const { prefs } = usePreferences(true, { keys: PREF_KEYS })
  const placedTheme = usePlacedTheme()
  const settings = useMemo(
    () => alertsCaptureSettings(opts?.settings, placedTheme),
    [opts?.settings, prefs.theme],
  )
  const [settingsOpen, setSettingsOpen] = useDockedSettingsState()   // Widget Settings window (density/widgetDock)
  const [journalMsg, setJournalMsg] = useJournalToast()
  // Wave 1 (P1-1): the destination+comment picker state; {anchor, capture}.
  const [captureMenu, setCaptureMenu] = useState(null)
  const settingsBtnRef = useRef(null)
  const rootRef = useRef(null)
  const patchSettings = useCallback(
    (patch) => onOptsChange?.({ ...(opts || {}), settings: { ...settings, ...patch } }),
    [opts, settings, onOptsChange],
  )
  const resetSettings = useCallback(
    () => onOptsChange?.({ ...(opts || {}), settings: null }),
    [opts, onOptsChange],
  )
  const rootStyle = useMemo(() => alertsWidgetStyleVars(settings), [settings])
  // The board header follows the Text size too (owner 12-01).
  useUctHeaderScale(headerScaleFor(ALERTS_TEXT_SIZES[settings.textSize] || ALERTS_TEXT_SIZES.m, ALERTS_TEXT_SIZES.m))
  // Alerts v2: the frame shows the icon and a hairline (like the Watchlist); the name + count go in its title row.
  const uctTitleRow = useUctHeaderSlotAlways('alerts')
  const menuVars = useMemo(() => {
    const canvas = settings.bgMode === 'gradient' ? (settings.bgGradient?.top || settings.bg) : settings.bg
    return menuThemeVars(canvas) || {}
  }, [settings])

  // ── Alerts data (active + triggered, % move ones included) — ALL of the user's, chart-independent ──
  const { data, mutate } = useSWR(
    user && !frozenAlerts ? ALERTS_URL : null,
    fetcher,
    { refreshInterval: 30000, dedupingInterval: 10000 },
  )
  const allAlerts = useMemo(
    () => (frozenAlerts ?? (Array.isArray(data) ? data : [])),
    [frozenAlerts, data],
  )

  // Lane R1 #2: armed, went off, or EXPIRED (its expiry passed before it went off: listed as such, never silently
  // gone and never "triggered"). A frozen capture is read off its own rows, never today's clock.
  const stateOf = useCallback(
    (a) => (frozenAlerts ? (a.is_active ? 'armed' : alertState(a, new Date(8.64e15))) : alertState(a)),
    [frozenAlerts],
  )
  const active = useMemo(() => allAlerts.filter(a => stateOf(a) === 'armed'), [allAlerts, stateOf])
  const triggered = useMemo(
    () => allAlerts.filter(a => stateOf(a) === 'fired')
      .sort((x, y) => String(y.triggered_at || '').localeCompare(String(x.triggered_at || ''))),
    [allAlerts, stateOf],
  )
  const expired = useMemo(
    () => allAlerts.filter(a => stateOf(a) === 'expired')
      .sort((x, y) => String(y.expires_at || '').localeCompare(String(x.expires_at || ''))),
    [allAlerts, stateOf],
  )

  // Live prices for every symbol we're showing, for the price-vs-level status.
  const priceSyms = useMemo(
    () => [...new Set(allAlerts.map(a => (a.sym || '').toUpperCase()).filter(Boolean))],
    [allAlerts],
  )
  const { prices } = useLivePrices(frozenAlerts ? [] : priceSyms)
  // Localhost with VITE_ALERTS_SAMPLE_PRICES=1 and no feed: a SAMPLE price per symbol, so "% away" can be tested.
  const sampleLevels = useMemo(() => {
    if (!SAMPLE_PRICES) return null
    const m = {}
    for (const a of allAlerts) { const k = String(a.sym || '').toUpperCase(); (m[k] = m[k] || []).push(Number(a.target_price)) }
    return m
  }, [allAlerts])
  const liveFor = useCallback(
    (s) => {
      if (frozenAlerts) return null
      const real = alertPriceOf(prices, s)
      if (real != null || !sampleLevels) return real
      return samplePriceFor(s, sampleLevels[String(s || '').toUpperCase()])
    },
    [frozenAlerts, prices, sampleLevels],
  )
  // Freeze exactly what the widget shows right now — shared by the one-click
  // default send AND the Wave 1 destination-picker, so both paths capture the
  // identical payload rather than re-deriving it a second time at Send.
  const doorCapture = useCallback(
    () => buildAlertsCapture(allAlerts, { priceOf: liveFor, settings }),
    [allAlerts, liveFor, settings],
  )
  useWidgetDoor(() => ({ capture: () => (journalDoor && !readOnly && allAlerts.length > 0 ? { kind: 'alerts', capture: doorCapture(), label: `${active.length} alerts` } : null) }))

  // ── Quick-add — any ticker, a price or a % move today, above/below, once or every time, an expiry ──
  const [ticker, setTicker] = useState('')
  const [dir, setDir] = useState('above')
  const [priceStr, setPriceStr] = useState('')
  const [kind, setKind] = useState('price')      // 'price' | 'pct_move'
  const [repeat, setRepeat] = useState(false)
  const [expiry, setExpiry] = useState('never')
  const [addRefused, setAddRefused] = useState(null)
  const move = kind === PCT_MOVE
  const cleanTicker = ticker.trim().toUpperCase()
  const canAdd = !!cleanTicker && levelOk(kind, priceStr, dir)
  // Alerts v2: the add row takes its options (once / every time, expiry) from the member's default template.
  const { settings: alertCenter } = useAlertSettings()
  const defaultTpl = ALERTS_V2 ? templateById(alertCenter, alertCenter.defaultTemplate) : null
  const addAlert = useCallback(async () => {
    if (!canAdd) return
    // A plain alert (price, once, never expires) is `{sym, target_price, direction}`, as before; only a chosen
    // option adds its key (the phone sheet's body).
    const r = await createPriceAlert(newAlertBody(defaultTpl
      ? { sym: cleanTicker, kind: 'price', value: priceStr, direction: dir, repeat: defaultTpl.fires === 'every', expiry: defaultTpl.expires || 'never' }
      : { sym: cleanTicker, kind, value: priceStr, direction: dir, repeat, expiry }))
    const refused = alertRefusal(r)
    setAddRefused(refused)
    if (refused) return                     // what was typed stays, to be corrected
    if (defaultTpl && r?.alert?.id) rememberTemplate(r.alert.id, defaultTpl.id)
    setTicker('')
    setPriceStr('')
    mutate()
  }, [canAdd, cleanTicker, priceStr, dir, kind, repeat, expiry, mutate, defaultTpl])

  // An armed alert's pencil: its own card on the chart (level, side, once / every time, expiry), the same editor a
  // notification opens. The linked chart follows the symbol.
  const editAlert = useCallback((a) => {
    goToSym(a.sym)
    setAlertSpotlight({ id: a.id, sym: String(a.sym || '').toUpperCase() })
  }, [goToSym])

  // Renew an expired alert in one tap: the same alert with a fresh expiry; the expired row is cleared once it is set.
  // Delete asks first (owner 12-28): the first click turns the x into a red "Delete?", the second deletes.
  const [confirmDel, setConfirmDel] = useState(null)
  const [renewing, setRenewing] = useState(null)
  const renewAlert = useCallback(async (a) => {
    setRenewing(a.id)
    const why = alertRefusal(await createPriceAlert(renewBody(a)))
    setAddRefused(why)                     // a refused renew says why, on the same line as a refused add
    if (!why) await deletePriceAlert(a.id)
    setRenewing(null)
    mutate()
  }, [mutate])

  const removeAlert = useCallback(async (id) => {
    try {
      await fetch(`/api/watchlist-alerts/${id}`, { method: 'DELETE' })
      mutate()
    } catch { /* non-fatal */ }
  }, [mutate])

  const renderRow = (a, isTriggered, isExpired = false) => {
    const dirCls = a.direction === 'above' ? styles.above : styles.below
    const live = isTriggered ? null : (frozenAlerts ? (a.priceAtCapture ?? null) : liveFor(a.sym))
    const level = frozenAlerts ? (a.levelAtCapture ?? Number(a.target_price)) : levelNow(a)
    const priceAbove = live != null ? live >= level : null
    const dirWord = a.direction === 'above' ? 'above ' : 'below '
    const isMove = isMoveAlert(a)
    const tags = optionTags(a)
    return (
      <div
        key={a.id}
        data-guide="alerts.row"
        className={`${styles.row}${isTriggered ? ' ' + styles.rowTriggered : ''}`}
        data-chrome-row=""
        onClick={readOnly ? undefined : () => goToSym(a.sym)}
        title={readOnly ? undefined : `Show ${a.sym} on the linked chart`}
      >
        <span className={`${styles.dirIcon} ${dirCls}`} title={a.direction === 'above' ? 'Cross above' : 'Cross below'} aria-hidden="true">
          {a.direction === 'above' ? '▲' : '▼'}
        </span>
        <div className={styles.main}>
          <div className={styles.line1}>
            <span className={styles.rowSym}>{a.sym}</span>
            <span className={styles.cond}>
              {isMove
                ? <span className={styles.target}>{moveText(a)}</span>
                : a.alert_type === 'line'
                ? <>{dirWord}line <span className={styles.target}>{alertPriceText(a.sym, a.target_price)}</span></>
                : a.alert_type === 'trendline'
                  ? <>{dirWord}trendline <span className={styles.target}>{alertPriceText(a.sym, level)}</span></>
                  : <>{dirWord}<span className={styles.target}>{alertPriceText(a.sym, a.target_price)}</span></>}
            </span>
          </div>
          <div className={styles.sub}>
            {isExpired
              ? `Expired${expiredOn(a) ? ` ${expiredOn(a)}` : ''} before it went off`
              : isTriggered
              ? (fmtDate(a.triggered_at) ? `Triggered ${fmtDate(a.triggered_at)}` : 'Triggered')
              : (fmtDate(a.created_at) ? `Set ${fmtDate(a.created_at)}` : '')}
            {tags && !isExpired && <span data-testid="alert-row-tags">{fmtDate(isTriggered ? a.triggered_at : a.created_at) ? tags : tags.replace(/^ · /, '')}</span>}
          </div>
          {/* the server's own sentence for an alert it can never check (alert_checkability.note) */}
          {!isTriggered && a.check_note && <div className={styles.refused} data-testid="alert-check-note">{a.check_note}</div>}
        </div>
        {!isTriggered && !isMove && (
          <span className={styles.right}>
            <span className={`${styles.status}${priceAbove == null ? '' : priceAbove ? ' ' + styles.statusAbove : ' ' + styles.statusBelow}`}>
              {priceAbove == null ? '—' : priceAbove ? 'Price above' : 'Price below'}
            </span>
          </span>
        )}
        {!readOnly && isExpired && (
        <button type="button" className={styles.renewBtn} data-testid="alert-row-renew" disabled={renewing === a.id}
          onClick={(e) => { e.stopPropagation(); renewAlert(a) }} aria-label={`Renew the ${a.sym} alert`}>Renew</button>
        )}
        {!readOnly && !isTriggered && !followsLine(a) && (
        <button type="button" className={styles.delBtn} data-testid="alert-row-edit"
          onClick={(e) => { e.stopPropagation(); editAlert(a) }} title="Edit alert" aria-label={`Edit the ${a.sym} alert`}>
          <UIcon name="edit" size={13} strokeWidth={2.2} gold={false} />
        </button>
        )}
        {!readOnly && (
        <button type="button" className={styles.delBtn} data-guide="alerts.delete" onClick={(e) => { e.stopPropagation(); removeAlert(a.id) }} title="Delete alert" aria-label="Delete alert">
          <UIcon name="x" size={13} strokeWidth={2.4} gold={false} />
        </button>
        )}
      </div>
    )
  }

  // ── Alerts v2 (build flag): the same widget, with tabs instead of three stacked sections, one quiet row per alert
  // (symbol · what it waits for · how far price is from it), and a footer into Alert settings and the Test alert.
  // The frame, header, gear, settings panel, quick-add and Journal doors above are unchanged. ──
  const [v2Tab, setV2Tab] = useState('active')
  const distanceOf = (a) => {
    if (isMoveAlert(a) || frozenAlerts) return null
    const live = liveFor(a.sym)
    const level = levelNow(a)
    if (live == null || !Number.isFinite(level) || !live) return null
    return Math.abs(level - live) / live * 100
  }
  // Round 10 (2026-12-28): the member's INDICATOR alerts list here too (Active tab), each with Pause / Resume (the
  // server's toggle: not checked while off), Snooze 1 hour (still checked, quiet) and Delete. Their edit is the chart's
  // indicator alert form; the row opens the symbol on the linked chart.
  const indOn = ALERTS_V2 && !frozenAlerts && !readOnly
  const { alerts: indAlerts } = useIndicatorAlerts(null, { enabled: indOn })
  const { catalog: indCatalog } = useIndicatorAlertCatalog({ enabled: indOn && indAlerts.length > 0 })
  const indByAddress = useMemo(() => plotsByAddress(indCatalog), [indCatalog])
  const indRows = indOn ? [...indAlerts].sort((x, y) => (y.created_at || 0) - (x.created_at || 0)) : []
  // Pause / Resume shows at once (the cached row flips), then the server's answer replaces it: a reload already in
  // the air when the member clicks must not paint the old state back over the click.
  const toggleInd = async (a) => {
    const flip = (cur) => (cur && Array.isArray(cur.alerts)
      ? { ...cur, alerts: cur.alerts.map((x) => (x.id === a.id ? { ...x, active: !a.active } : x)) } : cur)
    swrMutate(indicatorAlertsKey(null), flip, { revalidate: false })
    await toggleIndicatorAlert(a.id)
  }
  const [pausing, setPausing] = useState(null)
  const pauseAlert = async (a) => {
    setPausing(a.id)
    const r = await setPriceAlertPaused(a.id, !a.paused)
    setAddRefused(r.ok ? null : r.error)
    setPausing(null)
    mutate()
  }
  const v2Rows = v2Tab === 'fired' ? triggered.slice(0, 30) : v2Tab === 'expired' ? expired.slice(0, 30) : active
  const activeCount = active.length + indRows.length
  const renderIndRow = (a) => {
    const sym = String(a.sym || '').toUpperCase()
    const on = !!a.active
    const snoozed = on && a.state === 'snoozed' && Number(a.snooze_until) > 0   // the server's word, not this render's clock
    const light = !on ? styles.v2DotPaused : a.state === 'needs_attention' || a.state === 'error' ? styles.v2DotIdle : styles.v2DotOn
    const lightLabel = !on ? 'Paused' : snoozed ? 'Snoozed' : a.state === 'needs_attention' || a.state === 'error' ? 'Needs attention' : 'Waiting'
    const trig = a.triggered_at ? fmtDate(Number(a.triggered_at) * 1000) : ''
    const sub = [!on ? 'Paused' : snoozed ? `Snoozed until ${new Date(Number(a.snooze_until) * 1000).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}` : 'Indicator',
      trig ? `last triggered ${trig}${a.trigger_count > 1 ? ` · ${a.trigger_count}×` : ''}` : ''].filter(Boolean).join(' · ')
    const key = `ind-${a.id}`
    return (
      <div key={key} className={`${styles.v2Row}${!on ? ' ' + styles.v2RowPaused : ''}`} data-chrome-row="" data-testid="alert-row-indicator"
        onClick={() => goToSym(sym)} title={`Show ${sym} on the linked chart`}>
        <span className={styles.v2SymCell}>
          <span className={`${styles.v2Dot} ${light}`} title={lightLabel} aria-label={lightLabel} role="img" />
          <span className={styles.v2Logo}><CompanyLogo sym={sym} size={16} round /></span>
          <span className={styles.v2Sym}>{sym}</span>
        </span>
        <span className={styles.v2Main}>
          <span className={styles.v2What}>{indicatorAlertText(a, indByAddress)}</span>
          <span className={styles.v2Sub}>{sub}</span>
        </span>
        <span className={styles.v2Last}>{a.last_value != null && Number.isFinite(+a.last_value) ? String(+(+a.last_value).toFixed(2)) : '—'}</span>
        <span className={styles.v2Away}>—</span>
        <span className={styles.v2Acts}>
          {on && !snoozed && (
            <button type="button" className={styles.v2ActText} data-testid="alert-row-snooze"
              onClick={(e) => { e.stopPropagation(); snoozeIndicatorAlert(a.id, 60) }} title="Quiet for an hour, still checked" aria-label={`Snooze the ${sym} alert for an hour`}>Snooze</button>
          )}
          <button type="button" className={styles.v2ActText} data-testid="alert-row-pause"
            onClick={(e) => { e.stopPropagation(); toggleInd(a) }} aria-label={`${on ? 'Pause' : 'Resume'} the ${sym} alert`}>{on ? 'Pause' : 'Resume'}</button>
          {confirmDel === key ? (
            <button type="button" className={styles.v2DelConfirm} data-testid="alert-row-delete-confirm" autoFocus
              onClick={(e) => { e.stopPropagation(); setConfirmDel(null); deleteIndicatorAlert(a.id) }} onBlur={() => setConfirmDel(null)}
              aria-label={`Confirm: delete the ${sym} alert`}>Delete?</button>
          ) : (
            <button type="button" className={styles.v2Act} data-testid="alert-row-delete"
              onClick={(e) => { e.stopPropagation(); setConfirmDel(key) }} title="Delete alert" aria-label="Delete alert"><UIcon name="x" size={12} strokeWidth={2.4} gold={false} /></button>
          )}
        </span>
      </div>
    )
  }
  const renderRowV2 = (a) => {
    const state = stateOf(a)
    const armed = state === 'armed'
    const isMove = isMoveAlert(a)
    const level = frozenAlerts ? (a.levelAtCapture ?? Number(a.target_price)) : levelNow(a)
    const side = a.direction === 'above' ? 'above' : 'below'
    const what = isMove ? moveText(a)
      : a.alert_type === 'trendline' ? `Crosses ${side} trendline ${alertPriceText(a.sym, level, { dollar: false })}`
      : a.alert_type === 'line' ? `Crosses ${side} line ${alertPriceText(a.sym, a.target_price, { dollar: false })}`
      : `Crosses ${side} ${alertPriceText(a.sym, a.target_price, { dollar: false })}`
    const dist = armed ? distanceOf(a) : null
    const tags = optionTags(a).replace(/^ · /, '')
    const when = state === 'fired' ? (fmtDate(a.triggered_at) ? `Triggered ${fmtDate(a.triggered_at)}` : 'Triggered')
      : state === 'expired' ? `Expired${expiredOn(a) ? ` ${expiredOn(a)}` : ''}` : tags
    const sym = String(a.sym || '').toUpperCase()
    const live = isMove ? null : liveFor(a.sym)
    // The status light (owner 12-28): green = waiting, white = triggered, red = expired, grey = can't be checked.
    const paused = armed && !!a.paused
    const light = state === 'fired' ? styles.v2DotFired : state === 'expired' ? styles.v2DotExpired : paused ? styles.v2DotPaused : a.check_note ? styles.v2DotIdle : styles.v2DotOn
    const lightLabel = state === 'fired' ? 'Triggered' : state === 'expired' ? 'Expired' : paused ? 'Paused' : a.check_note ? 'Can’t be checked' : 'Waiting'
    const away = !armed ? (state === 'fired' ? 'Triggered' : 'Expired')
      : dist == null ? '—' : `${dist < 10 ? dist.toFixed(1) : Math.round(dist)}%`
    // Localhost / testing: make THIS alert go off as a sample (center card + its template's sound; nothing is saved).
    const testFire = (e) => {
      e.stopPropagation()
      const tpl = templateOf(alertCenter, a)
      popAlert({ id: `sample-${a.id}-${Date.now()}`, sym, what: what.replace(/^Crosses/, 'Crossed'), tone: side === 'above' ? 'up' : 'down',
        kind: isMove ? 'Move alert' : a.alert_type === 'trendline' ? 'Trendline alert' : 'Price alert', direction: side,
        template: tpl?.name || undefined, sample: true, href: `/charts?sym=${sym}&alert=${a.id}`, alertId: a.id, note: a.note || '' })
    }
    return (
      <div key={a.id} className={`${styles.v2Row}${paused ? ' ' + styles.v2RowPaused : ''}`} data-chrome-row="" data-guide="alerts.row"
        onClick={readOnly ? undefined : () => goToSym(a.sym)} title={readOnly ? undefined : `Show ${sym} on the linked chart`}>
        <span className={styles.v2SymCell}>
          <span className={`${styles.v2Dot} ${light}`} title={lightLabel} aria-label={lightLabel} role="img" />
          <span className={styles.v2Logo}><CompanyLogo sym={sym} size={16} round /></span>
          <span className={styles.v2Sym}>{sym}</span>
        </span>
        <span className={styles.v2Main}>
          <span className={styles.v2What}>{what}</span>
          {(when || paused || a.note) && <span className={styles.v2Sub}>{[paused ? 'Paused' : '', when, a.note ? `“${a.note}”` : ''].filter(Boolean).join(' · ')}</span>}
          {armed && a.check_note && <span className={styles.v2Note} data-testid="alert-check-note">{a.check_note}</span>}
        </span>
        <span className={styles.v2Last} title={SAMPLE_PRICES && live != null ? 'Sample price' : undefined}>{live == null ? '—' : alertPriceText(a.sym, live, { dollar: false })}</span>
        <span className={dist != null && dist < 1 ? styles.v2AwayNear : styles.v2Away}
          title={armed ? `How far the price is from the level${SAMPLE_PRICES ? ' (sample price)' : ''}` : undefined}>{away}</span>
        {!readOnly && (
          <span className={styles.v2Acts}>
            {armed && (
              <button type="button" className={styles.v2ActText} data-testid="alert-row-pause" disabled={pausing === a.id}
                onClick={(e) => { e.stopPropagation(); pauseAlert(a) }} aria-label={`${paused ? 'Resume' : 'Pause'} the ${sym} alert`}>{paused ? 'Resume' : 'Pause'}</button>
            )}
            {armed && ALERTS_TEST_TOOLS && (
              <button type="button" className={styles.v2Act} data-testid="alert-row-test" onClick={testFire}
                title="Make it go off (test)" aria-label={`Test the ${sym} alert`}><UIcon name="bell" size={12} gold={false} /></button>
            )}
            {state === 'expired' && (
              <button type="button" className={styles.v2ActText} data-testid="alert-row-renew" disabled={renewing === a.id}
                onClick={(e) => { e.stopPropagation(); renewAlert(a) }} aria-label={`Renew the ${sym} alert`}>Renew</button>
            )}
            {armed && !followsLine(a) && (
              <button type="button" className={styles.v2Act} data-testid="alert-row-edit"
                onClick={(e) => { e.stopPropagation(); goToSym(a.sym); openCreateAlert({ edit: a }) }} title="Edit alert" aria-label={`Edit the ${sym} alert`}>
                <UIcon name="edit" size={12} strokeWidth={2.2} gold={false} />
              </button>
            )}
            {confirmDel === a.id ? (
              <button type="button" className={styles.v2DelConfirm} data-testid="alert-row-delete-confirm" autoFocus
                onClick={(e) => { e.stopPropagation(); setConfirmDel(null); removeAlert(a.id) }} onBlur={() => setConfirmDel(null)}
                aria-label={`Confirm: delete the ${sym} alert`}>Delete?</button>
            ) : (
              <button type="button" className={styles.v2Act} data-guide="alerts.delete" data-testid="alert-row-delete"
                onClick={(e) => { e.stopPropagation(); setConfirmDel(a.id) }}
                title="Delete alert" aria-label="Delete alert"><UIcon name="x" size={12} strokeWidth={2.4} gold={false} /></button>
            )}
          </span>
        )}
      </div>
    )
  }

  const v2BarInner = ALERTS_V2 ? (
    <>
      <span className={styles.v2Tabs} role="tablist" aria-label="Alerts">
        {[['active', 'Active', activeCount], ['fired', 'Triggered', triggered.length], ['expired', 'Expired', expired.length]].map(([id, label, n]) => (
          <button key={id} type="button" role="tab" aria-selected={v2Tab === id}
            className={v2Tab === id ? styles.v2TabOn : styles.v2Tab} onClick={() => setV2Tab(id)}>
            {label}{n > 0 && <span className={styles.v2TabN}>{n}</span>}
          </button>
        ))}
      </span>
      {/* Narrow widget: one small pick list in place of the tabs, so a tab is never cut off. */}
      <select className={styles.v2TabPick} aria-label="Show" value={v2Tab} onChange={(e) => setV2Tab(e.target.value)}>
        <option value="active">Active</option>
        <option value="fired">Triggered</option>
        <option value="expired">Expired</option>
      </select>
      <span className={styles.v2Grow} />
      {SAMPLE_PRICES && <span className={styles.v2Sample} title="Localhost: no live feed, so prices are samples">Sample prices</span>}
      {!readOnly && (
        <>
          {ALERTS_TEST_TOOLS && <button type="button" className={styles.v2BarBtn} onClick={popSampleAlert} title="Show a sample alert (localhost)" data-testid="widget-test-alert">Test</button>}
          <button type="button" className={styles.v2BarIcon} onClick={() => openAlertSettings('templates')}
            title="Alert settings" aria-label="Alert settings"><UIcon name="sliders" size={13} gold={false} /></button>
          <button type="button" className={styles.v2Create} onClick={() => openCreateAlert()} data-testid="widget-create-alert" title="Create alert" aria-label="Create alert">
            <svg className={styles.v2CreatePlus} width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg><span className={styles.v2CreateLabel}>Create alert</span><span className={styles.v2CreateShort} aria-hidden="true">Create</span></button>
        </>
      )}
    </>
  ) : null

  return (
    <div ref={rootRef} className={styles.root} style={rootStyle}>
      {ALERTS_V2 && uctTitleRow && createPortal(
        // Owner 12-28: the tabs live in the title row, so the table starts where the Watchlist's does and rows line up.
        <span className={styles.v2Title}><span className={styles.v2TitleName}>Alerts</span><span className={styles.v2TitleSep} aria-hidden="true" /><span className={styles.v2TopBar}>{v2BarInner}</span></span>,
        uctTitleRow,
      )}
      {settingsOpen && (
        <NewsSettingsPanel
          title="Alerts settings"
          widgetType="alerts"
          showPerf={false}
          extraSections={[
            { label: 'Text size', rows: [{ key: 'textSize', label: 'Size', type: 'segmented', options: [
              { key: 's', label: 'S' }, { key: 'm', label: 'M' }, { key: 'l', label: 'L' },
            ] }] },
            { label: 'Alert accents', rows: [
              { key: 'aboveColor', label: 'Above', hint: 'cross-above' },
              { key: 'belowColor', label: 'Below', hint: 'cross-below' },
            ] },
          ]}
          settings={settings}
          onChange={patchSettings}
          onReset={resetSettings}
          onClose={() => setSettingsOpen(false)}
          gearEl={settingsBtnRef.current}
          hostEl={rootRef.current}
          themeVars={menuVars}
        />
      )}

      {/* Header: title + active count + gear (no chart link — this lists everything) */}
      <div className={styles.bar}>
        <span className={styles.titleWrap}>
          <UIcon name="bell" size={14} />
          <span className={styles.title}>Alerts</span>
          {!ALERTS_V2 && active.length > 0 && <span className={styles.countBadge}>{active.length}</span>}
        </span>
        {/* Send to Journal: freeze the alert list + live state into the note
            (payload capture — deleted alerts are unrecoverable; the capture is
            the only durable record of the list as it stood). */}
        {/* Cluster note (panel finding): .gearBtn here is ABSOLUTE right:8 —
            a position:static door floated beside the title instead of beside
            the gear. right:34 pairs them, same geometry as the calendar's. */}
        {!ALERTS_V2 && journalDoor && !readOnly && allAlerts.length > 0 && (
          <>
            <button
              type="button"
              className={styles.gearBtn}
              style={{ right: 34 }}
              onClick={async () => {
                setJournalMsg('sending…')
                setJournalMsg(await sendCaptureToJournal('alerts', doorCapture(), { label: `${active.length} alerts` }))
              }}
              title="Send these alerts to Journal"
              aria-label="Send these alerts to Journal"
            ><UIcon name="journal" size={13} /></button>
            {/* Wave 1 (P1-1): the optional destination + comment picker —
                a separate trigger next to the one-click default above. */}
            <button
              type="button"
              className={styles.gearBtn}
              style={{ right: 56 }}
              onClick={(e) => setCaptureMenu({
                anchor: { x: e.clientX, y: e.clientY }, capture: doorCapture(),
              })}
              title="Send to Journal — choose where"
              aria-label="Send to Journal — choose where"
            ><UIcon name="chevronDown" size={13} /></button>
          </>
        )}
        <JournalToast msg={journalMsg} />
        {captureMenu && (
          <CaptureMenu
            open
            onClose={() => setCaptureMenu(null)}
            anchor={captureMenu.anchor}
            widgetId="alerts"
            capture={captureMenu.capture}
            label={`${active.length} alerts`}
            onSent={setJournalMsg}
          />
        )}
        {!readOnly && (
        <UctCtrlPortal><button
          ref={settingsBtnRef}
          type="button"
          className={`${styles.gearBtn}${settingsOpen ? ' ' + styles.gearBtnActive : ''}`}
          onClick={() => setSettingsOpen(o => !o)}
          data-guide="widget.settings"
          title="Alerts widget settings"
          aria-label="Alerts widget settings"
        ><UIcon name="gear" size={13} /></button></UctCtrlPortal>
        )}
      </div>

      {/* Quick-add — any ticker, a level, above/below. Hidden in a frozen
          embed: it is a REAL POST. */}
      {/* Alerts v2 (owner 12-28): no add row; "Create alert" in the tabs row opens the Create alert window. */}
      {!readOnly && !ALERTS_V2 && (
      <div className={styles.quickAdd} data-guide="alerts.quickAdd" data-chrome="subrow">
        <Input aria-label="Ticker"
          className={styles.tickerInput}
          type="text"
          placeholder="Ticker"
          value={ticker}
          onChange={e => setTicker(e.target.value.toUpperCase())}
          onKeyDown={e => { if (e.key === 'Enter') addAlert() }}
          spellCheck={false}
          autoCapitalize="characters"
          maxLength={8}
        />
        <span className={styles.dirToggle} data-guide-dir="">
          <button
            type="button"
            className={`${styles.dirBtn} ${styles.dirBtnAbove}${dir === 'above' ? ' ' + styles.dirBtnOn : ''}`}
            onClick={() => setDir('above')}
          >{move ? 'Up' : 'Above'}</button>
          <button
            type="button"
            className={`${styles.dirBtn} ${styles.dirBtnBelow}${dir === 'below' ? ' ' + styles.dirBtnOn : ''}`}
            onClick={() => setDir('below')}
          >{move ? 'Down' : 'Below'}</button>
        </span>
        <Input aria-label="Price" {...(move ? { 'aria-label': 'Move in percent' } : {})}
          className={styles.priceInput}
          type="number"
          inputMode="decimal"
          step="0.01"
          placeholder={move ? '%' : 'Price'}
          value={priceStr}
          onChange={e => setPriceStr(e.target.value)}
          onKeyDown={e => { if (e.key === 'Enter') addAlert() }}
        />
        <button type="button" className={styles.addBtn} data-guide="alerts.set" onClick={addAlert} disabled={!canAdd}>
          <UIcon name="bell" size={11} gold={false} /> Set
        </button>
        <AlertOptionSelects className={styles.quickOptions} kind={kind} onKind={setKind}
          repeat={repeat} onRepeat={setRepeat} expiry={expiry} onExpiry={setExpiry} />
      </div>
      )}

      {!readOnly && addRefused && <div role="alert" className={ALERTS_V2 ? styles.v2Refused : styles.refused}>{addRefused}</div>}

      {ALERTS_V2 && (
        <>
          {!uctTitleRow && <div className={styles.v2Bar}>{v2BarInner}</div>}
          <div className={styles.v2List} role="tabpanel">
            {(v2Rows.length > 0 || (v2Tab === 'active' && indRows.length > 0)) && (
              <div className={styles.v2Head} aria-hidden="true">
                <span>Symbol</span><span>Alert</span><span className={styles.v2HeadLast}>Last</span><span className={styles.v2HeadAway}>{v2Tab === 'active' ? 'Away' : 'Status'}</span>
              </div>
            )}
            {v2Rows.length === 0 && !(v2Tab === 'active' && indRows.length > 0) && (
              <div className={styles.v2Empty}>
                {v2Tab === 'active' ? <>No alerts waiting.<br />Click Create alert, or right-click a chart and pick Add alert.</>
                  : v2Tab === 'fired' ? 'Nothing has triggered yet.' : 'No expired alerts.'}
              </div>
            )}
            {v2Rows.map(renderRowV2)}
            {v2Tab === 'active' && indRows.map(renderIndRow)}
            {v2Tab === 'fired' && !readOnly && (
              // Owner-facing difference (round 10): Triggered = your alerts that went off, kept as a record you can set
              // again; the bell's Inbox = every notification, these included.
              <div className={styles.v2Foot}>
                <span>Each of these also sent a notification.</span>
                <button type="button" className={styles.v2FootLink} data-testid="alerts-open-inbox" onClick={() => openBell('inbox')}>Open Inbox</button>
              </div>
            )}
          </div>
        </>
      )}

      {/* Body */}
      {!ALERTS_V2 && <div className={styles.list}>
        {active.length === 0 && triggered.length === 0 && expired.length === 0 && (
          <div className={styles.empty}>
            <span className={styles.emptyIcon}><UIcon name="bell" size={26} /></span>
            No alerts yet.<br />Add one above — any ticker, a price, above or below.
          </div>
        )}

        {active.length > 0 && (
          <>
            <div className={styles.sectionLabel}>Live Alerts · {active.length}</div>
            {active.map(a => renderRow(a, false))}
          </>
        )}

        {triggered.length > 0 && (
          <>
            <div className={styles.sectionLabel}>Recently triggered</div>
            {triggered.slice(0, 12).map(a => renderRow(a, true))}
          </>
        )}

        {expired.length > 0 && (
          <>
            <div className={styles.sectionLabel}>Expired · {expired.length}</div>
            {expired.slice(0, 12).map(a => renderRow(a, true, true))}
          </>
        )}
      </div>}
    </div>
  )
}
