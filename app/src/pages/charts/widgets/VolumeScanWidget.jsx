/**
 * Volume Surge widget — the "Situational Awareness" relative-volume scanner.
 *
 * A live, whole-market leaderboard of stocks REACTING right now: an unusual spike
 * in trading volume that is SUSTAINED over the last minute AND is moving in price
 * (dark-pool / non-directional prints are structurally excluded). The top row is
 * the strongest sustained relative-volume surge; a name that spikes then fades
 * decays back down within ~a minute. The ultimate job is to surface a stock the
 * instant size + price move together — often before the catalyst hits the wires.
 *
 * Same UCT skin + settings model as the New Highs / Lows scanner and H/L Pulse: it
 * reuses their chrome tokens (--nh-*), the same ⚙ settings panel, and the same
 * per-widget theme, so the three line up side by side and follow "Apply to: All
 * widgets" chart themes together.
 *
 * Data: GET /api/volume-scan/live (the volume_live accumulator; pre/RTH/post). Polls
 * ~2s during market hours. Clicking a row routes the ticker into this widget's color
 * group so a paired chart follows. RVOL / move filters are debounced local state.
 */
import { useDockedSettingsState } from '../density/widgetDock'
import { useWidgetDoor } from '../widgetDoors'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import useLongPress from '../../../components/mobile/useLongPress'
import MoreDoor from '../../../components/mobile/MoreDoor'
import useMobileSWR from '../../../hooks/useMobileSWR'
import usePreferences, { parsePref } from '../../../hooks/usePreferences'
// (2026-12-02) a keyed reader (hooks/usePreferences `keys`): this renders again only when one of these changes, not on
// every save of any preference (the board saves its layout and linked tickers while the member works)
const PREF_KEYS = ['volume_scan_lists']
import { useWorkspace } from '../WorkspaceContext'
import usePlacedTheme from '../../../hooks/usePlacedTheme'
import useKeepOnScreen from '../../../hooks/useKeepOnScreen'
import { menuThemeVars } from '../../../utils/dividerColor'
import UIcon from '../../../components/ui/UIcon'
import CoverageLine from '../../../components/provenance/CoverageLine'
import CompanyLogo from '../../../components/CompanyLogo'
import NhnlSettingsPanel from './NhnlSettingsPanel'
import { mergeNhnlSettings, nhnlDefaultsForTheme, nhnlWidgetStyleVars } from './nhnlSettings'
import { ScopeControl, AddTickerBar, makeListHelpers } from './VolumeScanLists'
import chrome from './NewHighsLowsWidget.module.css'
import styles from './VolumeScanWidget.module.css'
import JournalDoor from './JournalDoor'
import { byTierDesc, volumeScanUrl, buildVolumeScanCapture } from './captures/volumescanCapture'
import { fmtStamp } from './captures/boardOpts'
import { sectionFetcher } from '../../../components/research/sections/sectionFetch'
import { formatCompact } from '../../../lib/presentation/presentationPrimitives'
import UctCtrlPortal from '../UctCtrlPortal'  // owner 11-14: the ⚙ goes top-right on the board

// TERM-033: a failed read THROWS (sectionFetcher). It used to resolve to `null`, which this
// widget drew as "Warming up…", a scanner that never finished warming. Now SWR keeps the last good answer through a failed poll, and a
// failure with nothing to stand on says so, with a Retry. A 402 stays an absent answer.
const fetcher = (url) => sectionFetcher(url).then((d) => (d?.paywalled ? null : d))

const WINDOW_LABEL = { rth: 'LIVE', pre: 'PRE-MARKET', post: 'POST-MARKET', closed: 'CLOSED' }

// The signal column shows the surge TIER (not a raw RVOL multiple) — this is a
// composite-signal scanner, not a plain relative-volume list. Rows still RANK by the
// underlying sustained RVOL; the tier is what's shown. T1 Notable → T5 Extreme.
const TIER_NAME = { 1: 'Notable', 2: 'Elevated', 3: 'High', 4: 'Very High', 5: 'Extreme' }

function fmtTime(iso) {
  if (!iso) return ''
  try {
    return new Date(iso).toLocaleTimeString('en-US', {
      hour: 'numeric', minute: '2-digit', second: '2-digit', timeZone: 'America/New_York',
    })
  } catch { return '' }
}

const fmtPrice = (p) => (typeof p === 'number' ? (p >= 100 ? p.toFixed(1) : p.toFixed(2)) : '')
const fmtPct = (v) => (typeof v === 'number' ? `${v >= 0 ? '+' : ''}${v.toFixed(1)}%` : '')
// TERM-066: the K/M suffix comes from lib/presentation (formatCompact) on this line's own
// ladder (K rounds with Math.round). Exported for widgetFormatters.term066.test.js.
const DOLLAR_TIERS = [{ at: 1e6, suffix: 'M', decimals: 1 }, { at: 1e3, suffix: 'K', decimals: 'round' }]
export const fmtDollar = (d) => {
  if (typeof d !== 'number' || d <= 0) return ''
  return formatCompact(d, { tiers: DOLLAR_TIERS, prefix: '$', absent: '' })
}

// Extreme-surge alert: a white triple-pulse the moment the server flags a row as a
// genuinely SHARP move on big volume (`flash` = big volume AND a sudden range expansion
// vs the stock's own recent 1–5-min candles — NOT a smooth 45° grind at elevated volume).
// A heavy-volume name shades its tier colour; ONLY a big + SHARP move flashes white.
// Fires only on the transition INTO flash; a row already flashing on first render never
// re-fires.
function SurgeFlash({ flash }) {
  const wasFlash = useRef(!!flash)
  const [k, setK] = useState(0)
  useEffect(() => {
    if (flash && !wasFlash.current) setK((x) => x + 1)
    wasFlash.current = !!flash
  }, [flash])
  if (k === 0) return null
  return <span key={k} className={styles.surgeFlash} aria-hidden="true" />
}

// Two columns only — Symbol · Vol Surge (the RVOL ×). Every top-N name is shown,
// ranked by RVOL (lit first); a name that MEETS the criteria lights the WHOLE row
// in its tier colour (TC2000-style filled block, dark ink), the rest stay dark. On
// each price tick the row flashes. Clicking charts the ticker.
function Row({ e, onPick, logos, onContext }) {
  // Right-click, or a 500 ms hold on touch (iOS never fires contextmenu): the row's list menu.
  const rowPress = useLongPress((ev) => onContext?.(ev, e.sym))
  // `pending` = a name just added to a custom list, shown INSTANTLY before its first
  // server reading lands (placeholder row so the add feels immediate).
  const cls = e.pending
    ? styles.unlit
    : e.lit
      ? `${styles.lit} ${styles['t' + (e.tier || 1)]}`
      : styles.unlit
  // Description used as an aria-label (NOT title) — a `title` shows a native hover
  // tooltip that obscures the chart; aria-label keeps it accessible with no popup.
  const desc = e.pending
    ? `${e.sym} — added to your list (waiting for the first reading)`
    : `${e.sym} — ${e.rvol}× relative volume (last ~10m)${e.rvol_day != null ? `, ${e.rvol_day}× on the day` : ''}${e.burst ? `, ${e.burst}× burst` : ''}, ${fmtPct(e.move)} in the last few min (${fmtPct(e.pct)} on day) at $${fmtPrice(e.price)}${e.dvol ? ` · ${fmtDollar(e.dvol)} traded in the last min` : ''}${e.lit ? '' : ' — below criteria'}`
  const Tag = onPick ? 'button' : 'div'   // a note's row is plain text
  const row = (
    <Tag
      type={onPick ? 'button' : undefined}
      role={onContext ? undefined : 'listitem'}
      className={`${styles.row} ${cls}`}
      data-chrome-row=""
      onClick={onPick ? () => onPick(e.sym) : undefined}
      {...(onContext ? rowPress : {})}
      aria-label={desc}
    >
      {!e.pending && <SurgeFlash flash={e.flash} />}
      <span className={styles.symCell}>
        {logos && <CompanyLogo sym={e.sym} size={15} round />}
        <span className={styles.sym}>{e.sym}</span>
      </span>
      <span className={styles.surge}>
        {e.pending ? '…' : (
          <>
            <span className={styles.tierCode}>T{e.tier || 1}</span>
            <span className={styles.tierName}>{TIER_NAME[e.tier || 1] || ''}</span>
          </>
        )}
      </span>
    </Tag>
  )
  if (!onContext) return row
  // A list's row has a menu: on touch its visible ⋯ door opens it (the same onContext the hold and right-click run).
  return (
    <div role="listitem" className={styles.rowItem}>
      {row}
      <MoreDoor className={styles.rowDoor} label={e.sym} onOpen={(ev) => onContext(ev, e.sym)} />
    </div>
  )
}

// `frozen`: what a note captured (captures/volumescanCapture.js), drawn by this same widget with nothing live.
export default function VolumeScanWidget({ color, opts, onOptsChange, frozen = null }) {
  const { setGroupSym } = useWorkspace() || {}
  const showLogos = frozen ? frozen.showLogos === true : opts?.showLogos === true   // company logos next to tickers (default OFF)

  const onPick = useCallback((sym) => {
    if (color && sym) setGroupSym?.(color, sym)
  }, [color, setGroupSym])
  const toggleLogos = useCallback((v) => onOptsChange?.({ ...opts, showLogos: v }), [opts, onOptsChange])

  // Appearance settings — same per-widget model + ⚙ panel as the NH/NL scanner.
  const placedTheme = usePlacedTheme(opts?.placedTheme)
  const settings = useMemo(() => mergeNhnlSettings(opts?.settings || null), [opts?.settings])
  const styleVars = useMemo(() => nhnlWidgetStyleVars(settings), [settings])
  const rootRef = useRef(null)
  const gearRef = useRef(null)
  const [settingsOpen, setSettingsOpen] = useDockedSettingsState()   // Widget Settings window (density/widgetDock)
  const patchSettings = useCallback(
    (p) => onOptsChange?.({ ...opts, settings: { ...settings, ...p } }),
    [opts, onOptsChange, settings])
  const resetSettings = useCallback(
    () => onOptsChange?.({ ...opts, settings: nhnlDefaultsForTheme(placedTheme) }),
    [opts, onOptsChange, placedTheme])
  const panelThemeVars = useMemo(
    () => (styleVars['--nh-bg'] ? menuThemeVars(settings.bgMode === 'gradient' ? settings.bgGradient?.top : settings.bg) : null) || null,
    [styleVars, settings])

  // ── Custom scan lists — scan ONLY the user's names, else the top-1,000 liquid
  // universe. The LIST DEFINITIONS live on the user's ACCOUNT (preference
  // `volume_scan_lists`), so they persist across every layout + widget instance until
  // deleted — NOT in per-widget opts (which vanish when a widget is closed). Only the
  // per-widget ACTIVE selection stays in opts, so two widgets can watch different lists.
  const { prefs, setPref, loading: prefsLoading, readFailed: prefsReadFailed } = usePreferences(true, { keys: PREF_KEYS })
  const lists = useMemo(() => {
    const arr = parsePref(prefs?.volume_scan_lists, [])
    return Array.isArray(arr) ? arr : []
  }, [prefs?.volume_scan_lists])
  const activeListId = opts?.volActive || null
  const activeList = useMemo(() => lists.find(l => l.id === activeListId) || null, [lists, activeListId])
  const commitLists = useCallback(
    (nextLists, nextActiveId) => {
      setPref('volume_scan_lists', nextLists)                       // account-wide, durable
      onOptsChange?.({ ...opts, volActive: nextActiveId ?? null })  // per-widget selection
    },
    [setPref, opts, onOptsChange])
  const listHelpers = useMemo(() => makeListHelpers(lists, activeListId, commitLists), [lists, activeListId, commitLists])
  // One-time migration: lists used to live per-widget in opts.volLists — move any still
  // there up to the account so a pre-existing list isn't lost on the next widget close.
  const migratedRef = useRef(false)
  useEffect(() => {
    if (migratedRef.current) return
    // ⛔ (Lane M1, 2026-12-20) ONLY ONTO A READ ANSWER. Before the preferences answer (or after a refused read, served
    // as `{}`) "the account has no lists" is not known, and the widget's old copy replaced the account-wide lists.
    if (prefsLoading || prefsReadFailed) return
    const legacy = Array.isArray(opts?.volLists) ? opts.volLists : []
    const acct = parsePref(prefs?.volume_scan_lists, null)
    if (legacy.length && !Array.isArray(acct)) {
      migratedRef.current = true
      setPref('volume_scan_lists', legacy)
      onOptsChange?.({ ...opts, volLists: undefined })   // drop the stale per-widget copy
    }
  }, [opts, prefs?.volume_scan_lists, setPref, onOptsChange, prefsLoading, prefsReadFailed])
  const customEmpty = !!(activeList && activeList.syms.length === 0)
  const [ctxMenu, setCtxMenu] = useState(null)   // {sym,x,y} right-click "remove from list" menu
  const ctxRef = useRef(null)
  useKeepOnScreen(ctxRef, !!ctxMenu)   // whole on the screen, however low the row is
  const onRowContext = useCallback((ev, sym) => {
    ev.preventDefault()
    setCtxMenu({ sym, x: ev.clientX, y: ev.clientY })
  }, [])
  useEffect(() => {
    if (!ctxMenu) return
    // Ignore mousedowns INSIDE the menu — otherwise this capture-phase close fires
    // before the menu button's own handler, so "Remove" would never run (the bug).
    const onDown = (ev) => { if (ctxRef.current && ctxRef.current.contains(ev.target)) return; setCtxMenu(null) }
    const onWheel = () => setCtxMenu(null)
    document.addEventListener('mousedown', onDown, true)
    document.addEventListener('wheel', onWheel, true)
    return () => { document.removeEventListener('mousedown', onDown, true); document.removeEventListener('wheel', onWheel, true) }
  }, [ctxMenu])

  // Show every name in scope (ranked by surge); the criteria only decide colour. An empty
  // custom list fetches nothing (null URL) — the empty-state + add-bar show instead.
  const url = frozen ? null : volumeScanUrl(opts, activeList)
  const { data: live, error, mutate } = useMobileSWR(url, fetcher, {
    refreshInterval: 2000,       // feel live; server accumulates every ~2.5s
    dedupingInterval: 1200,
    marketHoursOnly: true,
    revalidateOnFocus: false,
  })

  const data = frozen || live
  const rows = data?.rows || []
  // For a custom list, drive the visible rows off the LIST itself so add/remove is
  // instant: keep the server-ranked rows that are still on the list, then append any
  // just-added names as pending placeholders (filled in on the next ~2s poll).
  const displayRows = useMemo(() => {
    if (frozen) return rows
    // Highest tier always on top (see byTierDesc), whatever order the server ranked in.
    if (!activeList) return [...rows].sort(byTierDesc)
    const want = activeList.syms
    const wantSet = new Set(want)
    const present = rows.filter(r => wantSet.has(r.sym)).sort(byTierDesc)
    const presentSet = new Set(present.map(r => r.sym))
    const pending = want.filter(s => !presentSet.has(s)).map(s => ({ sym: s, rvol: null, lit: false, pending: true }))
    return [...present, ...pending]
  }, [rows, activeList, frozen])
  const window = data?.window || 'rth'
  const isActive = window !== 'closed'
  const stamp = WINDOW_LABEL[window] || ''
  const canSend = !frozen && isActive && displayRows.some(r => !r.pending)
  const buildCapture = () => (canSend
    ? { capture: buildVolumeScanCapture({ rows: displayRows, data: live }, { listName: activeList?.name, showLogos }), label: 'Volume surge' } : null)
  useWidgetDoor(() => ({ options: () => ({ list: [{ value: null, label: 'Top 1,000' }, ...lists.map(l => ({ value: l.id, label: l.name }))] }), capture: () => { const b = buildCapture(); return b && { kind: 'volumescan', ...b } } }))

  return (
    <div ref={rootRef} className={chrome.wrap} style={styleVars}>
      {settingsOpen && (
        <NhnlSettingsPanel
          settings={settings}
          onChange={patchSettings}
          onReset={resetSettings}
          onClose={() => setSettingsOpen(false)}
          gearEl={gearRef.current}
          hostEl={rootRef.current}
          themeVars={panelThemeVars}
          title="Volume surge settings"
          showLogos={showLogos}
          onToggleLogos={toggleLogos}
          widgetType="volumescan"
        />
      )}
      {/* Toolbar: LIVE + time on the left, gear on the right, the scope pill CENTERED
          between two flex spacers — so it sits mid-toolbar when wide and packs back
          toward LIVE as the widget narrows. */}
      {frozen ? (
        <div className={chrome.toolbar}>
          <span className={chrome.live}>Volume Surge</span>
          <span className={chrome.asof}>{frozen.listName}{frozen.total > rows.length ? ` · top ${rows.length} of ${frozen.total}` : ''}</span>
          <span className={chrome.spacer} />
          <span className={chrome.stamp}>{fmtStamp(frozen.asof)}</span>
        </div>
      ) : (
      <div className={chrome.toolbar} data-chrome="subrow">
        <span className={`${chrome.live} ${isActive ? chrome.liveOn : ''}`}>
          <span className={chrome.dot} aria-hidden="true" />{stamp}
        </span>
        {data?.asof && <span className={chrome.asof}>{fmtTime(data.asof)} ET</span>}
        <span className={chrome.spacer} />
        <ScopeControl lists={lists} activeId={activeListId} helpers={listHelpers} themeVars={panelThemeVars} />
        <span className={chrome.spacer} />
        <JournalDoor widgetId="volumescan" what="this surge list" ready={canSend} build={buildCapture} />
        <UctCtrlPortal><button
          ref={gearRef}
          type="button"
          className={`${chrome.gear} ${settingsOpen ? chrome.gearOn : ''}`}
          data-guide="widget.settings" onClick={() => setSettingsOpen(o => !o)}
          title="Volume Surge settings"
          aria-label="Volume Surge settings"
        >
          <UIcon name="gear" size={13} gold={false} />
        </button></UctCtrlPortal>
      </div>
      )}

      {!isActive ? (
        <div className={chrome.empty}>
          <div className={chrome.emptyTitle}>Market closed</div>
          <div className={chrome.emptySub}>
            The Volume Surge scanner runs 4:00 AM – 8:00 PM ET (pre-market, regular, and post-market).
          </div>
        </div>
      ) : (
        <>
          <div className={chrome.rows} role="list">
            <div className={`${chrome.sideHead} ${styles.head}`}>
              <span className={styles.headSym}>SYMBOL</span>
              <span className={styles.headSurge}>SIGNAL</span>
            </div>
            {customEmpty && !frozen ? (
              <div className={styles.none}>This list is empty — add tickers below to start scanning it.</div>
            ) : error && !data ? (
              <div className={styles.none} role="alert">
                The Volume Surge read failed; this is not an empty scan.{' '}
                <button type="button" className={chrome.retry} onClick={() => mutate()}>Retry</button>
              </div>
            ) : displayRows.length === 0 ? (
              <div className={styles.none}>
                {activeList ? 'Warming up your list…' : 'Warming up… (baselines build over the first minute)'}
              </div>
            ) : (
              displayRows.map((e) => (
                <Row key={e.sym} e={e} onPick={frozen ? null : onPick} logos={showLogos}
                  onContext={activeList && !frozen ? onRowContext : undefined} />
              ))
            )}
          </div>
          {activeList && !frozen && <AddTickerBar list={activeList} helpers={listHelpers} />}
          {/* TERM-047: the backend's four-count receipt (dark: absent -> renders nothing). */}
          <CoverageLine coverage={data?.coverage ?? null} density="widget" />
        </>
      )}

      {ctxMenu && activeList && (
        <div ref={ctxRef} className={styles.rowMenu} style={{ top: ctxMenu.y, left: ctxMenu.x }} role="menu">
          <button type="button" className={styles.rowMenuItem}
            onMouseDown={(ev) => { ev.preventDefault(); listHelpers.removeSym(activeListId, ctxMenu.sym); setCtxMenu(null) }}>
            <UIcon name="trash" size={12} gold={false} />
            <span>Remove from {activeList.name}</span>
          </button>
        </div>
      )}
    </div>
  )
}
