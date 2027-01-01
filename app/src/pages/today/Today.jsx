// app/src/pages/today/Today.jsx — the member's own dashboard, the phone and tablet home (iOS app program, 2026-12-19).
//
// Owner decision: the app opens to Today, "a customizable dashboard". Seven widgets, each a short read of a page the
// member already has (Morning Wire, alerts, breadth and exposure, watchlist, UCT 20, movers, catalysts), each with a
// door to that page. Customize arranges and hides them; the arrangement is the `today_layout` preference
// (`todayLayout.js`), so it follows the member across devices.
//
// ⛔ NO NEW DATA PATH. Every widget reads an endpoint and SWR key a page already reads, or mounts the tile that page
// mounts (MarketBreadth, MoversSidebar, CatalystTable), so Today adds no server work and no new polling site: the
// alerts list shares AlertBell's key (AlertBell is in the top bar, so it is already polling it), and the Wire and UCT 20
// reads are one-shot (no refreshInterval) and revalidate on focus and pull-to-refresh.
import { useCallback, useContext, useEffect, useMemo, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import useSWR, { useSWRConfig } from 'swr'
import { AuthContext } from '../../context/AuthContext'
import usePreferences from '../../hooks/usePreferences'
import { useFlagged } from '../../hooks/useFlagged'
import useRealtimePrices from '../../hooks/useRealtimePrices'
import { useIsTouch } from '../../hooks/useBreakpoint'
import { USER_LISTS_URL, userListsFetcher, userListRows } from '../../hooks/useUserTickerSet'
import jsonFetcher from '../../utils/jsonFetcher'
import { relativeTime } from '../../lib/presentation/relativeTime'
import { safeInternalPath } from '../../utils/safeInternalPath'
import { renderInlineMarkdown } from '../../lib/inlineMarkdown'
import { topPickSyms } from '../setupFeedback'
import PullToRefresh from '../../components/PullToRefresh'
import MarketBreadth from '../../components/tiles/MarketBreadth'
import MoversSidebar from '../../components/MoversSidebar'
import CatalystTable from '../../components/tiles/CatalystTable'
import Sheet from '../../components/mobile/Sheet'
import UIcon from '../../components/ui/UIcon'
import CoinGeckoCredit, { listCreditSource } from '../../components/attribution/CoinGeckoCredit'
import { isPairShaped } from '../../lib/pairShape'
import ErrorState from '../../components/ErrorState'
import useMarketOpen from '../../hooks/useMarketOpen'
import useSessionState from '../dashboard/useSessionState'
import PickUpCard, { pickUpUnknownHere } from './PickUpCard'
import NewsWidget, { NEWS_URL } from './NewsWidget'
import { showXPosts } from '../../lib/xPosts'
import {
  TODAY_LAYOUT_KEY, TODAY_WIDGETS, normalizeTodayLayout, moveWidget, setWidgetShown, visibleWidgets, DEFAULT_TODAY_LAYOUT,
  FLAGGED_CHOICE, setTodayWatchlist,
} from './todayLayout'
import styles from './Today.module.css'
import { wireLead } from './wireLead'
import { quoteNumber, quotePercent, quotePrice, quoteSpoken, quoteTone } from '../../lib/presentation/quoteFormat'
import { etHour, etLongDate } from '../../lib/presentation/marketTime'

const PREF_KEYS = [TODAY_LAYOUT_KEY]
/** The longest Today keeps its widgets unseen on a device's first launch, waiting for the Pick up answer (PickUpCard.jsx):
 *  measured live it answers 0.3 s after it is asked (phone profile, 4x CPU + Fast 4G). Past this, the widgets show. */
export const PICKUP_WAIT_MAX_MS = 1500
const SESSION_LABEL = { PREMARKET: 'Pre-market', LIVE: 'Market open', CLOSED: 'Market closed', WEEKEND: 'Weekend' }

function greeting(now = new Date()) {
  const h = etHour(now)
  if (h < 12) return 'Good morning'
  if (h < 17) return 'Good afternoon'
  return 'Good evening'
}

const num = (v) => (v == null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v))
// lib/presentation/quoteFormat, the one quote formatter of every phone screen: "1,234.56" (this card dropped the cents
// at 1,000 and above: "1,235"), "0.0045" (was "0.00"), "+1.23%" / "0.00%" in grey.
const fmtPx = (v) => quotePrice(v)
const QUOTE_TONE = { up: styles.up, down: styles.down, flat: '', none: '' }
/** What VoiceOver / TalkBack reads for a quote row: "NVDA, 181.20, up 2.30 percent" (", delayed" when stale). */
export function quoteLabel(sym, px, chg, stale = false) {
  const parts = [sym]
  if (px != null) parts.push(fmtPx(px))
  const move = quoteSpoken(chg)
  if (move) parts.push(move)
  if (stale) parts.push('delayed')
  return parts.join(', ')
}

// The Wire's lead (its own module, so the app's offline snapshot reads the same words without loading this page).
export { wireLead }

function Card({ w, children, onCustomize, to = w.to, openLabel }) {
  return (
    <section className={styles.card} data-today-widget={w.id} aria-labelledby={`today-${w.id}`}>
      <header className={styles.cardHead}>
        <h2 id={`today-${w.id}`} className={styles.cardTitle}>
          <UIcon name={w.icon} size={15} />
          <span>{w.title}</span>
        </h2>
        {w.to && (
          <Link to={to} className={styles.open} aria-label={openLabel}>
            {w.open}
            <UIcon name="chevronRight" size={14} gold={false} />
          </Link>
        )}
      </header>
      <div className={styles.cardBody}>{children}</div>
    </section>
  )
}

function WireWidget() {
  const { data, error, mutate } = useSWR('/api/rundown', jsonFetcher, { revalidateOnFocus: true })
  const lead = useMemo(() => wireLead(data?.html), [data?.html])
  const picks = useMemo(() => topPickSyms(data?.html).slice(0, 8), [data?.html])
  // A failed read says so, with Retry (the app's one section-error block; top-tier audit round 2, Lane E2), but only
  // when there is nothing to show: a failed RE-read (focus, resume, pull) keeps the last good Wire on screen.
  if (error && !data) return <ErrorState compact testId="today-wire-error" message="The Wire could not be read right now." onRetry={() => mutate()} />
  // (QA pass 4 round 2) the placeholder is the Wire card's own height, not the 64 px every card shared: the first two
  // cards replacing short placeholders moved the page 0.13 on a first launch (phone profile)
  if (!data) return <div className={`${styles.skeleton} ${styles.skeletonWire}`} aria-busy="true" />
  return (
    <div>
      {data.date && <div className={styles.kicker}>{data.date}</div>}
      {lead ? <p className={styles.lead}>{lead}</p> : <p className={styles.muted}>Today&rsquo;s Wire is not out yet.</p>}
      {picks.length > 0 && (
        <div className={styles.chips} aria-label="Top picks">
          {picks.map((s) => <Link key={s} to={`/charts?sym=${encodeURIComponent(s)}`} className={styles.chip}>{s}</Link>)}
        </div>
      )}
    </div>
  )
}

// "My alerts" (app defect D12, 2026-12-19): the price alerts the member is WATCHING first, then what fired. It read
// only fired notifications, so an account with three active alerts and nothing fired yet was told "No alerts yet".
function AlertsWidget() {
  const auth = useContext(AuthContext)
  const userId = auth?.user?.id ?? null
  const navigate = useNavigate()
  // AlertBell's own key: one request between them, and the bell's poll keeps this fresh.
  const { data, error, mutate } = useSWR(userId ? ['/api/alerts?limit=20', userId] : null, ([url]) => jsonFetcher(url))
  // The chart menus' key (hooks/useWatchlistAlerts.js): one request between them.
  const { data: watching, mutate: mutateWatching } = useSWR(userId ? '/api/watchlist-alerts' : null, jsonFetcher)
  const active = Array.isArray(watching) ? watching.filter((x) => x && x.is_active) : []
  const fired = Array.isArray(data) ? data.filter((x) => !x?.data?.tweet_url || showXPosts()).slice(0, active.length ? 3 : 4) : []
  if (error && !data && !active.length) {
    return <ErrorState compact testId="today-alerts-error" message="Your alerts could not be read right now." onRetry={() => Promise.all([mutate(), mutateWatching()])} />
  }
  if (!data && !watching) return <div className={`${styles.skeleton} ${styles.skeletonAlerts}`} aria-busy="true" />
  if (!fired.length && !active.length) {
    return <p className={styles.muted}>No alerts yet. Set one from any chart and it lands here and in the bell.</p>
  }
  return (
    <div>
      {active.length > 0 && (
        <>
          <div className={styles.kicker}>Watching {active.length}</div>
          <ul className={styles.list} data-today-alerts-active="">
            {active.slice(0, 4).map((x) => (
              <li key={`w${x.id}`}>
                <button type="button" className={styles.row}
                  onClick={() => navigate(`/charts?sym=${encodeURIComponent(x.sym)}`)}>
                  <span className={styles.rowMain}>
                    <span className={styles.rowTitle}>{x.sym}</span>
                    <span className={styles.rowSub}>{alertLevelText(x)}</span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
      {fired.length > 0 && (
        <>
          {active.length > 0 && <div className={styles.kicker}>Fired</div>}
          <ul className={styles.list}>
            {fired.map((x) => {
              // ⛔ safeInternalPath needs the origin: without it every row was null, so every fired row was disabled.
              // A catalyst / news / filing alert's `/today?hub=SYM` opens the hub right here (lib/hubLink.js).
              const to = safeInternalPath(x.data?.research_url, window.location.origin)
              return (
                <li key={x.id}>
                  <button type="button" className={styles.row} disabled={!to} onClick={() => to && navigate(to)}>
                    <span className={styles.rowMain}>
                      <span className={`${styles.rowTitle} ${!x.read ? styles.unread : ''}`}>{renderInlineMarkdown(x.title)}</span>
                      {x.message && <span className={styles.rowSub}>{renderInlineMarkdown(x.message)}</span>}
                    </span>
                    {x.created_at && <span className={styles.rowMeta}>{relativeTime(x.created_at)}</span>}
                  </button>
                </li>
              )
            })}
          </ul>
        </>
      )}
    </div>
  )
}

/** "Crosses above $150.00" for a stored price alert. */
export function alertLevelText(x) {
  const price = quotePrice(quoteNumber(x?.target_price), { dollar: true, absent: '' })
  return `Crosses ${x?.direction === 'above' ? 'above' : 'below'} ${price}`.trim()
}

function QuoteRows({ syms, empty }) {
  const navigate = useNavigate()
  const { prices, staleSymbols } = useRealtimePrices(syms)
  if (!syms.length) return <p className={styles.muted}>{empty}</p>
  // (2026-12-30) CoinGecko's plan wants its credit visible beside its price, and a finger has no hover: one small line
  // under the rows while one of them shows a CoinGecko price. A list that names a coin holds the line's height from the
  // start, so the credit arriving with the first quote moves nothing under the card.
  const credit = listCreditSource(syms, prices)
  return (
    <>
    <ul className={styles.list}>
      {syms.map((s) => {
        const q = prices?.[s]
        const chg = num(q?.change_pct)
        // Top-tier audit #5: a symbol the stream reports stale (every live source quiet during the session; never when the
        // market is closed) is dimmed, so an old number never reads as live. #14: the row reads as one sentence.
        const stale = !!staleSymbols?.has(s)
        return (
          <li key={s}>
            <button type="button" className={styles.row} onClick={() => navigate(`/charts?sym=${encodeURIComponent(s)}`)}
              aria-label={quoteLabel(s, num(q?.price), chg, stale)} data-stale={stale ? '' : undefined}>
              <span className={styles.sym}>{s}</span>
              <span className={styles.px}>{fmtPx(num(q?.price))}</span>
              <span className={`${styles.chg} ${QUOTE_TONE[quoteTone(chg)]}`}>{quotePercent(chg)}</span>
            </button>
          </li>
        )
      })}
    </ul>
    {(credit || syms.some(isPairShaped)) && (
      <div className={styles.credit} data-today-credit=""><CoinGeckoCredit source={credit} /></div>
    )}
    </>
  )
}

/** The list "My watchlist" shows when nothing is flagged (Lane L1, 2026-12-20): the member's first own watchlist that
 *  holds tickers (the lists come newest-edited first), else the first list at all; null when the member has none.
 *  The card read only the flags, so a member with a real list (the App Review account's "Large Caps" of 8) saw it empty. */
export function primaryWatchlist(lists) {
  const rows = userListRows(lists).filter((wl) => wl && typeof wl === 'object')
  if (!rows.length) return null
  const symsOf = (wl) => (Array.isArray(wl.items) ? wl.items : [])
    .map((it) => String(it?.sym || it?.ticker || '').toUpperCase()).filter(Boolean)
  const best = rows.find((wl) => symsOf(wl).length > 0) || rows[0]
  return { id: best.id, name: String(best.name || 'Watchlist'), syms: [...new Set(symsOf(best))] }
}

// ⛔ (phone UX audit #16, 2026-12-29) THE HINT NAMES A CONTROL THAT IS REALLY THERE. It said "(the flag button)" and no
// chart has one: a phone chart's bottom bar has a STAR (it opens the watchlist) and flagging is a row in its ⋯ sheet;
// the desktop chart flags with Shift+F. The one flag control every touch screen shows is the star beside a ticker in
// search (components/search/SearchRowActions.jsx StarButton, "Add NVDA to Flagged"), so touch names that, and a
// keyboard gets its key (the same words as the Watchlists page).
export const FLAG_HINT_TOUCH = 'Flag a ticker and it shows here with its price: tap the star beside it in search.'
export const FLAG_HINT_KEYS = 'Flag a ticker on any chart (Shift+F) and it shows here with its price.'
function FlagHint() {
  return useIsTouch() ? FLAG_HINT_TOUCH : FLAG_HINT_KEYS
}

const listSyms = (wl) => [...new Set((Array.isArray(wl?.items) ? wl.items : [])
  .map((it) => String(it?.sym || it?.ticker || '').toUpperCase()).filter(Boolean))]

/** Every list the card can switch to (Lane AL, round 3 #10): Flagged when anything is flagged, then the member's own
 *  lists in the server's order. `value` is what `today_layout.watchlist` stores. */
export function watchlistOptions(flaggedSyms, lists) {
  const out = flaggedSyms?.length ? [{ value: FLAGGED_CHOICE, name: 'Flagged' }] : []
  for (const wl of userListRows(lists)) {
    if (wl && typeof wl === 'object' && wl.id != null) out.push({ value: String(wl.id), name: String(wl.name || 'Watchlist') })
  }
  return out
}

/** What the card shows for the member's `choice`: that list when it still exists, else the default (Flagged when
 *  anything is flagged, else the first own list with tickers). null when there is nothing at all. */
export function pickWatchlist(choice, flaggedSyms, lists) {
  const flagged = flaggedSyms?.length ? { value: FLAGGED_CHOICE, name: 'Flagged', syms: flaggedSyms } : null
  if (choice === FLAGGED_CHOICE && flagged) return flagged
  if (choice != null && choice !== FLAGGED_CHOICE) {
    const wl = userListRows(lists).find((x) => x && x.id != null && String(x.id) === String(choice))
    if (wl) return { value: String(wl.id), name: String(wl.name || 'Watchlist'), syms: listSyms(wl), id: wl.id }
  }
  if (flagged) return flagged
  const best = primaryWatchlist(lists)
  return best ? { value: String(best.id), name: best.name, syms: best.syms, id: best.id } : null
}

/** Where the watchlist card's "Open" goes: the list it shows, through the Charts workspace's ?openWatchlist= door
 *  (ChartsWorkspace WATCH_KEY_RE), with ?ensure=watchlist so the phone opens that widget as the page. */
export function watchlistHref(value) {
  if (value == null || value === '') return '/charts'
  const key = value === FLAGGED_CHOICE ? 'flagged' : `user:${encodeURIComponent(String(value))}`
  return `/charts?openWatchlist=${key}&ensure=watchlist`
}

function WatchlistWidget({ choice = null, onChoose, onShown }) {
  const auth = useContext(AuthContext)
  const { flagged } = useFlagged()
  const flaggedSyms = useMemo(() => (flagged || []).slice(0, 8), [flagged])
  // The app shell's own key and fetcher: LogoPrewarm already polls it at the app root, so this shares that one
  // cache entry and adds no request and no polling site of its own. Read with flags too: the switcher lists them.
  const { data: lists, error: listsError, mutate: mutateLists } = useSWR(auth?.user ? USER_LISTS_URL : null, userListsFetcher, {
    revalidateOnFocus: false,
  })
  const shown = useMemo(() => pickWatchlist(choice, flaggedSyms, lists), [choice, flaggedSyms, lists])
  const options = useMemo(() => watchlistOptions(flaggedSyms, lists), [flaggedSyms, lists])
  const syms = useMemo(() => (shown ? shown.syms.slice(0, 8) : []), [shown])
  // A list the member picked waits for the lists (it cannot be shown before they answer); Flagged shows at once.
  const waitingForChoice = choice != null && choice !== FLAGGED_CHOICE && lists === undefined
  // The header's "Open" follows the list on screen (its text never changes, so nothing moves when it lands).
  const shownValue = waitingForChoice ? null : shown?.value ?? null
  const shownName = waitingForChoice ? null : shown?.name ?? null
  useEffect(() => { onShown?.(shownValue == null ? null : { value: shownValue, name: shownName }) }, [onShown, shownValue, shownName])
  if (!waitingForChoice && shown?.value === FLAGGED_CHOICE) {
    return <ListBody shown={shown} options={options} onChoose={onChoose} syms={syms} />
  }
  // A failed read is said, with Retry: it held the placeholder for ever.
  if (auth?.user && lists === undefined && listsError) {
    return <ErrorState compact testId="today-watchlist-error" message="Your watchlists could not be read right now." onRetry={() => mutateLists()} />
  }
  if (auth?.user && lists === undefined) return <div className={styles.skeleton} aria-busy="true" />
  if (!shown) return <QuoteRows syms={[]} empty={<FlagHint />} />
  return <ListBody shown={shown} options={options} onChoose={onChoose} syms={syms} />
}

// The card's first line names the list, and with two or more to choose from it IS the switcher: a dropdown in the
// same line (the same height either way, so the line turning into a switcher moves nothing).
function ListBody({ shown, options, onChoose, syms }) {
  const flaggedList = shown.value === FLAGGED_CHOICE
  return (
    <div data-today-watchlist={flaggedList ? FLAGGED_CHOICE : (shown.id ?? '')}>
      <div className={`${styles.kicker} ${styles.wlHead}`}>
        {options.length > 1 && onChoose ? (
          <select className={styles.wlPick} aria-label="Watchlist to show" value={shown.value}
            onChange={(e) => onChoose(e.target.value)}>
            {options.map((o) => <option key={o.value} value={o.value}>{o.name}</option>)}
          </select>
        ) : <span>{shown.name}</span>}
      </div>
      <QuoteRows syms={syms} empty={flaggedList ? <FlagHint />
        : `${shown.name} has no tickers yet. Add some from Watchlists, or flag one on any chart.`} />
    </div>
  )
}

function Uct20Widget() {
  const { data, error, mutate } = useSWR('/api/leadership', jsonFetcher, { revalidateOnFocus: true })
  const { data: port } = useSWR('/api/uct20/portfolio', jsonFetcher, { revalidateOnFocus: false })
  const stocks = Array.isArray(data) ? data : Array.isArray(data?.stocks) ? data.stocks : []
  const syms = useMemo(() => stocks.slice(0, 6).map((r) => r.ticker ?? r.sym ?? r.symbol).filter(Boolean), [stocks])
  const wireDate = typeof data?.last_updated === 'string' ? data.last_updated.slice(0, 10) : null
  const added = wireDate ? (port?.open_positions ?? []).filter((p) => p.entry_date === wireDate).map((p) => p.symbol) : []
  const dropped = wireDate ? [...new Set((port?.trades ?? []).filter((t) => t.exit_date === wireDate).map((t) => t.symbol))] : []
  // Only with nothing to show: a failed re-read keeps the last good list (as the Wire card does).
  if (error && !data) return <ErrorState compact testId="today-uct20-error" message="The UCT 20 could not be read right now." onRetry={() => mutate()} />
  if (!data) return <div className={styles.skeleton} aria-busy="true" />
  return (
    <div>
      <div className={styles.kicker} data-today-uct20-changes>
        {added.length || dropped.length
          ? <>Today:{added.map((s) => <span key={`a${s}`} className={styles.up}> +{s}</span>)}{dropped.map((s) => <span key={`d${s}`} className={styles.down}> −{s}</span>)}</>
          : 'No changes on the latest rebuild'}
      </div>
      <QuoteRows syms={syms} empty="The list is rebuilding." />
    </div>
  )
}

const BODIES = {
  wire: WireWidget,
  alerts: AlertsWidget,
  breadth: () => <MarketBreadth />,
  watchlist: WatchlistWidget,
  uct20: Uct20Widget,
  movers: () => <MoversSidebar />,
  catalysts: () => <CatalystTable />,
  news: NewsWidget,
}

function CustomizeSheet({ open, onClose, layout, onChange }) {
  return (
    <Sheet open={open} onClose={onClose} variant="bottom-sheet" title="Customize Today">
      <p className={styles.sheetHint}>Show the widgets you want, in the order you want. It syncs to your other devices.</p>
      <ul className={styles.editList}>
        {layout.order.map((id, i) => {
          const w = TODAY_WIDGETS.find((x) => x.id === id)
          const shown = !layout.hidden.includes(id)
          return (
            <li key={id} className={styles.editRow} data-today-edit={id}>
              <label className={styles.editToggle}>
                <input type="checkbox" checked={shown} onChange={(e) => onChange(setWidgetShown(layout, id, e.target.checked))} />
                <UIcon name={w.icon} size={15} />
                <span>{w.title}</span>
              </label>
              <button type="button" className={styles.editMove} aria-label={`Move ${w.title} up`} disabled={i === 0}
                onClick={() => onChange(moveWidget(layout, id, -1))}><UIcon name="chevronUp" size={16} gold={false} /></button>
              <button type="button" className={styles.editMove} aria-label={`Move ${w.title} down`} disabled={i === layout.order.length - 1}
                onClick={() => onChange(moveWidget(layout, id, 1))}><UIcon name="chevronDown" size={16} gold={false} /></button>
            </li>
          )
        })}
      </ul>
      <button type="button" className={styles.reset} onClick={() => onChange(DEFAULT_TODAY_LAYOUT)}>Reset to the default</button>
    </Sheet>
  )
}

/** What a pull on Today re-reads: the rundown, leaders, breadth, movers, the watchlist card's lists, the alerts card's
 *  watched alerts, the UCT 20 card's book and the market news. */
export const TODAY_REFRESH_KEYS = Object.freeze([
  '/api/rundown', '/api/leadership', '/api/breadth', '/api/movers', USER_LISTS_URL, '/api/watchlist-alerts',
  '/api/uct20/portfolio', NEWS_URL,
])

export default function Today() {
  const auth = useContext(AuthContext)
  const { prefs, setPref } = usePreferences(true, { keys: PREF_KEYS })
  const [local, setLocal] = useState(null)
  const layout = local || normalizeTodayLayout(prefs?.[TODAY_LAYOUT_KEY])
  const [editing, setEditing] = useState(false)
  // The exchange's calendar decides: by the clock alone a holiday, and the afternoon of a half day, said "Market open".
  const clock = useSessionState(), { isOpen, isPremarket } = useMarketOpen()
  const session = isOpen ? 'LIVE' : isPremarket ? 'PREMARKET' : clock === 'WEEKEND' ? clock : 'CLOSED'
  const { mutate } = useSWRConfig()
  // The first launch on this device: the widgets are laid out but unseen until the Pick up card knows whether it is there
  // (it sits above them), so its arrival moves nothing on screen. A device that has had an answer holds the card's room
  // instead (PickUpCard), and never waits here.
  const [settling, setSettling] = useState(() => !!auth?.user?.id && pickUpUnknownHere())
  const settle = useCallback(() => setSettling(false), [])
  useEffect(() => {
    if (!settling) return undefined
    const t = setTimeout(settle, PICKUP_WAIT_MAX_MS)
    return () => clearTimeout(t)
  }, [settling, settle])

  const change = useCallback((next) => {
    setLocal(next)
    setPref('today_layout', JSON.stringify(next)) // literal for the S5 CP2 rail: TODAY_LAYOUT_KEY
  }, [setPref])
  const [wlShown, setWlShown] = useState(null)
  const chooseList = useCallback((value) => change(setTodayWatchlist(layout, value)), [change, layout])

  // Pull to refresh: every widget's own read, re-read in place (never a page reload). The alerts card's feed is keyed
  // `[url, userId]` (the bell's key), so it is matched by its url.
  const refresh = useCallback(() => Promise.all([
    ...TODAY_REFRESH_KEYS.map((k) => mutate(k)),
    mutate((k) => Array.isArray(k) && typeof k[0] === 'string' && k[0].startsWith('/api/alerts?')),
  ]), [mutate])

  const first = (auth?.user?.display_name || '').trim().split(' ')[0]
  const widgets = visibleWidgets(layout)
  const today = etLongDate(new Date())

  return (
    <div className={styles.page} data-today>
      <PullToRefresh onRefresh={refresh}>
        <header className={styles.hero}>
          <div>
            <div className={styles.date}>
              {today}
              {session && <span className={styles.session} data-session={session}>{SESSION_LABEL[session] || ''}</span>}
            </div>
            <h1 className={styles.hello}>{greeting()}{first ? `, ${first}` : ''}</h1>
          </div>
          <button type="button" className={styles.customize} onClick={() => setEditing(true)} aria-haspopup="dialog">
            <UIcon name="sliders" size={16} gold={false} />
            <span>Customize</span>
          </button>
        </header>
        {/* Lane Y4 (D5): the member's places on their other devices, above everything (renders nothing when none) */}
        <PickUpCard onSettled={settle} />
        <div className={styles.grid} style={settling ? { visibility: 'hidden' } : undefined} data-today-settling={settling ? '' : undefined}>
          {widgets.map((w) => {
            const Body = BODIES[w.id]
            // The watchlist card's list is part of the layout (today_layout.watchlist), so the choice syncs with it.
            const extra = w.id === 'watchlist' ? { choice: layout.watchlist ?? null, onChoose: chooseList, onShown: setWlShown } : null
            const head = w.id === 'watchlist' && wlShown
              ? { to: watchlistHref(wlShown.value), openLabel: `Open ${wlShown.name}` } : null
            return <Card key={w.id} w={w} {...head}><Body {...extra} /></Card>
          })}
          {!widgets.length && (
            <p className={styles.muted}>Every widget is hidden. <button type="button" className={styles.linkBtn} onClick={() => setEditing(true)}>Customize</button> to bring some back.</p>
          )}
        </div>
      </PullToRefresh>
      <CustomizeSheet open={editing} onClose={() => setEditing(false)} layout={layout} onChange={change} />
    </div>
  )
}
