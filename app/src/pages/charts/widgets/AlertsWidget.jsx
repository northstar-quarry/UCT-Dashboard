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
import { useEffect, useCallback, useMemo, useRef, useState } from 'react'
import useSWR from 'swr'
import { alertRefusal } from '../../../lib/priceAlert'
import { alertPriceText } from '../../../lib/alertPrice'
import { createPriceAlert } from '../../../hooks/useWatchlistAlerts'
import {
  PCT_MOVE, alertState, expiredOn, followsLine, isMoveAlert, levelOk, moveText, newAlertBody, optionTags, renewBody,
} from '../../../lib/alertKinds'
import { deletePriceAlert } from '../../../hooks/priceAlertEdits'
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
import { useUctHeaderScale, headerScaleFor } from '../uctHeaderSlot'
import { ALERTS_URL, levelNow, alertsCaptureSettings, alertPriceOf, buildAlertsCapture } from './captures/alertsCapture'
import styles from './AlertsWidget.module.css'
import Input from '../../../components/ui/Input'
import UctCtrlPortal from '../UctCtrlPortal'  // owner 11-14: the ⚙ goes top-right on the board
import { ALERTS_V2 } from '../../../alerts2/flag'
import { popSampleAlert, openAlertSettings } from '../../../alerts2/popBus'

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
  const liveFor = useCallback(
    (s) => (frozenAlerts ? null : alertPriceOf(prices, s)),
    [frozenAlerts, prices],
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
  const addAlert = useCallback(async () => {
    if (!canAdd) return
    // A plain alert (price, once, never expires) is `{sym, target_price, direction}`, as before; only a chosen
    // option adds its key (the phone sheet's body).
    const refused = alertRefusal(await createPriceAlert(newAlertBody({
      sym: cleanTicker, kind, value: priceStr, direction: dir, repeat, expiry,
    })))
    setAddRefused(refused)
    if (refused) return                     // what was typed stays, to be corrected
    setTicker('')
    setPriceStr('')
    mutate()
  }, [canAdd, cleanTicker, priceStr, dir, kind, repeat, expiry, mutate])

  // An armed alert's pencil: its own card on the chart (level, side, once / every time, expiry), the same editor a
  // notification opens. The linked chart follows the symbol.
  const editAlert = useCallback((a) => {
    goToSym(a.sym)
    setAlertSpotlight({ id: a.id, sym: String(a.sym || '').toUpperCase() })
  }, [goToSym])

  // Renew an expired alert in one tap: the same alert with a fresh expiry; the expired row is cleared once it is set.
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
  const v2Rows = v2Tab === 'fired' ? triggered.slice(0, 30) : v2Tab === 'expired' ? expired.slice(0, 30) : active
  const nearCount = active.filter((a) => { const d = distanceOf(a); return d != null && d < 1 }).length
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
    const when = state === 'fired' ? (fmtDate(a.triggered_at) ? `Went off ${fmtDate(a.triggered_at)}` : 'Went off')
      : state === 'expired' ? `Expired${expiredOn(a) ? ` ${expiredOn(a)}` : ''}` : tags
    return (
      <div key={a.id} className={styles.v2Row} data-chrome-row="" data-guide="alerts.row"
        onClick={readOnly ? undefined : () => goToSym(a.sym)} title={readOnly ? undefined : `Show ${a.sym} on the linked chart`}>
        <span className={styles.v2Sym}>{String(a.sym || '').toUpperCase()}</span>
        <span className={styles.v2Main}>
          <span className={styles.v2What}>{what}</span>
          {when && <span className={styles.v2Sub}>{when}</span>}
          {armed && a.check_note && <span className={styles.refused} data-testid="alert-check-note">{a.check_note}</span>}
        </span>
        {armed && (
          <span className={styles.v2Dist} title="How far the price is from the level">
            {dist != null && <span className={styles.v2Meter} aria-hidden="true"><span style={{ width: `${Math.max(6, 100 - Math.min(100, dist * 10))}%` }} /></span>}
            <span className={dist != null && dist < 1 ? styles.v2DistNear : styles.v2DistText}>{dist == null ? '—' : `${dist < 10 ? dist.toFixed(1) : Math.round(dist)}% away`}</span>
          </span>
        )}
        {!readOnly && state === 'expired' && (
          <button type="button" className={styles.renewBtn} data-testid="alert-row-renew" disabled={renewing === a.id}
            onClick={(e) => { e.stopPropagation(); renewAlert(a) }} aria-label={`Renew the ${a.sym} alert`}>Renew</button>
        )}
        {!readOnly && armed && !followsLine(a) && (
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

  return (
    <div ref={rootRef} className={styles.root} style={rootStyle}>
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
          {active.length > 0 && <span className={styles.countBadge}>{active.length}</span>}
        </span>
        {/* Send to Journal: freeze the alert list + live state into the note
            (payload capture — deleted alerts are unrecoverable; the capture is
            the only durable record of the list as it stood). */}
        {/* Cluster note (panel finding): .gearBtn here is ABSOLUTE right:8 —
            a position:static door floated beside the title instead of beside
            the gear. right:34 pairs them, same geometry as the calendar's. */}
        {journalDoor && !readOnly && allAlerts.length > 0 && (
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
      {!readOnly && (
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

      {!readOnly && addRefused && <div role="alert" className={styles.refused}>{addRefused}</div>}

      {ALERTS_V2 && (
        <>
          <div className={styles.v2Tabs} role="tablist" aria-label="Alerts">
            {[['active', 'Active', active.length], ['fired', 'Went off', triggered.length], ['expired', 'Expired', expired.length]].map(([id, label, n]) => (
              <button key={id} type="button" role="tab" aria-selected={v2Tab === id}
                className={v2Tab === id ? styles.v2TabOn : styles.v2Tab} onClick={() => setV2Tab(id)}>
                {label}{n > 0 && <span className={styles.v2TabN}>{n}</span>}
              </button>
            ))}
          </div>
          <div className={styles.list} role="tabpanel">
            {v2Rows.length === 0 && (
              <div className={styles.empty}>
                {v2Tab === 'active' ? <>No armed alerts.<br />Add one above, or right-click a chart and pick Add alert.</>
                  : v2Tab === 'fired' ? 'Nothing has gone off yet.' : 'No expired alerts.'}
              </div>
            )}
            {v2Rows.map(renderRowV2)}
          </div>
          {!readOnly && (
            <div className={styles.v2Foot}>
              <span className={styles.v2FootText}>{active.length} armed{nearCount > 0 ? ` · ${nearCount} within 1%` : ''}</span>
              <span className={styles.v2Grow} />
              <button type="button" className={styles.v2FootBtn} onClick={popSampleAlert}>Test alert</button>
              <button type="button" className={styles.v2FootBtn} onClick={() => openAlertSettings('templates')}>Alert settings</button>
            </div>
          )}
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
