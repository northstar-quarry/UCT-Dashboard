/**
 * One closed trade's own page, /journal-2-0/trade/:id.
 *
 *   the head      the way back and ‹ ›, then the symbol, its side and result, Replay, Research and one "…" menu
 *                 (save it, share it, customize this page)
 *   the panels    in the member's own order (lib/pageLayouts.js): the result, the chart, plan vs execution, notes and
 *                 tags, linked notes, executions, before and after, the Compass review, the market at entry
 *   the keys      j / → and k / ← walk the trades of the list it was opened from; Esc goes back
 *
 * A card with nothing to say is one quiet line, and what is seldom read is folded (components/pageParts.jsx).
 */

import { Fragment, useCallback, useEffect, useMemo, useRef, useState, Suspense } from 'react'
import { Link, Navigate, useNavigate, useLocation, useOutletContext, useParams, useSearchParams } from 'react-router-dom'
import useSWR, { useSWRConfig } from 'swr'
import useTradeInk from '../../lib/useTradeInk'
import { optionHref } from '../../lib/tradeLinks'
import { closedLast, tradeInScope } from '../../lib/tradeLog'
import { noteOnItsWay, saveTrade, saveTradeNote, tradeUrl, typedOn, unsentNote, withOpenChanges } from '../../lib/tradeSaves'
import { useWayBack } from '../../lib/wayBack'
import { SkeletonLine } from '../../../../components/Skeleton'
import usePrivacyOn from '../../../../components/a11y/usePrivacyOn'
import useJ2Trades from '../../hooks/useJ2Trades'
import lazyChunk from '../../lib/lazyChunk'
import useJ2SelectedAccount from '../../hooks/useJ2SelectedAccount'
import useJ2Settings from '../../hooks/useJ2Settings'
import TradeReview from '../TradeReview'
import TagChipPicker from '../TagChipPicker'
import { money, moneySigned, percent, dateWord, isStop } from '../../../../lib/journal-2-0'
import { scopeFromSearchParams } from '../../../../lib/journal-2-0/scope'
import { showAppToast } from '../../../../lib/appToast'
import { useIsPaid } from '../../../../context/AuthContext'
import UIcon from '../../../../components/ui/UIcon'
import ChoiceMenu from '../../../../components/chart/ChoiceMenu'
import { useIsPhone } from '../../../../hooks/useBreakpoint'
import { isModalOpen } from '../../../../utils/modalOpen'
import { registerShortcuts } from '../../../command/shortcutRegistry'
import { useFeatureFlag } from '../../featureFlags'
import { outcomeModel, buildTradeMarkers, hasDateOnlyFill, neighborIds } from './tradePageModel'
import TradeScreenshots from './TradeScreenshots'
import AdherenceChecklist from './AdherenceChecklist'
import TagSuggestions from './TagSuggestions'
import TradeMoreMenu from './TradeMoreMenu'
import BackLink from '../BackLink'
import LoadFailed from '../LoadFailed'
import ResearchMenu from '../ResearchMenu'
import { Field, Figure, Fold, NoFigure, Signed } from '../pageParts'
import useTagSuggestions from '../../hooks/useTagSuggestions'
import LinkedNotesPanel from '../notebook/LinkedNotesPanel'
import EntryContextCard from '../EntryContextCard'
import { planGradingEnabled } from '../../hooks/usePlanGrade'
import { notebookFlag } from '../../lib/offline/notebookFlags'
import usePreferences from '../../../../hooks/usePreferences'
import { LAYOUT_PREF, DEFAULT_LAYOUT, normalizeLayout, resolvePanels } from '../../lib/pageLayouts'
import { pageLayoutsEnabled } from '../../lib/pageLayoutsFlag'
import Toast from '../Toast'
// The Customize editor loads only when the menu row is pressed (its slot holds the lazy import).
import PageLayoutEditorSlot from '../layout/PageLayoutEditorSlot'
// P4b: the shared layouts library, opened from Customize. The door holds the gallery's lazy import.
import LayoutLibraryDoor from '../layout/LayoutLibraryDoor'
import { sectionFetcher } from '../../../../components/research/sections/sectionFetch'
import p from '../pageParts.module.css'
import styles from './TradeDetailPage.module.css'

// The SAME chart the /charts workspace renders — identity row, session toggle,
// market clock, timeframe bar, market-cap/earnings/UCT-rating meta, settings
// gear and drawing tools. Lazy, so none of it lands in the eager entry chunk.
const ChartPane = lazyChunk(() => import('../../../../components/chart/pane/ChartPane'))
// Wave 13 lane 13A: the plan-grade card is loaded only while its gate is latched on, so the
// trade page's own graph is unchanged with the feature dark.
const PlanGradeCard = lazyChunk(() => import('./PlanGradeCard'))
// Loaded when Replay is pressed: it carries the main chart's settings reader.
const TradeReplay = lazyChunk(() => import('./TradeReplay'))
// Wave 13 lane 13I-2: before and after (dark behind notebook_visual_playbook_enabled).
const TradeBeforeAfter = lazyChunk(() => import('./TradeBeforeAfter'))

// Why one of the two figures read off the price bars is a dash, and what each of them says when it is there.
const WHY = {
  later: 'Worked out overnight, from the day’s price bars.',
  noBars: 'There are no price bars for this trade.',
  underlying: 'Not worked out for options: only the price of the stock is known.',
  neverUp: 'The price never moved in your favor.',
  neverDown: 'The price never moved against you, so there is no risk to measure by.',
}
const EFFICIENCY_IS = 'How much of the best move you kept.'
const TRUE_R_IS = 'Your result against the furthest the price went against you. It needs no stop.'

// The five timeframes this page has always had, in ChartPane's own timeframe bar.
const TF_CODES = ['5', '30', '60', 'D', 'W']
const INTRADAY = new Set(['5', '30', '60'])

// TERM-033: a failed read THROWS (sectionFetcher). It used to resolve to `null`, which
// the page rendered as "This trade isn't available. It may have been deleted" for a 500
// or a dropped connection: a claim about the trade made out of a failed request. A 404
// is still "not available"; any other failure now says the read failed, with a Retry.
const fetcher = (url) => sectionFetcher(url).then((d) => (d?.paywalled ? null : d))

/** Said at the field that did not save, where the member is looking. */
const NotSaved = () => <p className={`${p.wrong} ${styles.notSaved}`} role="alert">That was not saved. Nothing is lost: try again.</p>

/** Bar-by-bar replay of this trade (own modal chart — see TradeReplay). */
function ReplayButton({ trade }) {
  const [open, setOpen] = useState(false)
  if (!trade?.symbol || !trade?.entryDate) return null
  return (
    <>
      <button type="button" className={p.act} aria-label="Replay" title="Replay this trade bar by bar" onClick={() => setOpen(true)}>
        <UIcon name="play" size={13} gold={false} /><span className={p.actWord}>Replay</span>
      </button>
      {open && <Suspense fallback={null}><TradeReplay trade={trade} onClose={() => setOpen(false)} /></Suspense>}
    </>
  )
}

/** "opt:<id>" is an option trade, as a row of closed trades names it beside its `strategyId`: it opens in its window. */
export default function TradeDetailPage() {
  const { id } = useParams()
  return id?.startsWith('opt:') ? <Navigate to={optionHref(id.slice(4))} replace /> : <ShareTrade />
}

function ShareTrade() {
  const ink = useTradeInk()   // its marks on the chart
  const onPhone = useIsPhone()
  const { id } = useParams()
  const navigate = useNavigate()
  const location = useLocation()
  const [searchParams] = useSearchParams()
  const frame = useOutletContext()
  const { openSettings } = frame || {}
  const framed = frame ? '' : undefined       // inside the Journal's own frame, which has a margin already (pageParts.module.css)
  const isPrivate = usePrivacyOn()

  const [tf, setTf] = useState('D')
  const [note, setNote] = useState({ of: null, from: '', text: '' })      // whose note it is, what the box held last, what it says now
  const [stopForm, setStopForm] = useState(null)      // { of, text, wrong, saving }: the form for a stop, on the trade it was opened on
  const [notSaved, setNotSaved] = useState(null)      // { id, field } of the last change that did not save
  const failed = notSaved?.id === id ? notSaved.field : null
  // The Customize editor (P4a). What the page has to say is shown HERE, on the page, because the sheet that raises
  // "Layout saved." is unmounted by the very save that raises it, and a menu closes on the row that was pressed.
  const [customizing, setCustomizing] = useState(false)
  const [said, setSaid] = useState(null)
  // P4b: "Find shared layouts" closes Customize and opens the library, so one sheet is open at a time.
  const [findingLayouts, setFindingLayouts] = useState(false)
  const findLayouts = () => { setCustomizing(false); setFindingLayouts(true) }
  // P4b-T8 m2 (D-46 class): the library's opener is Find, which unmounted with the editor, so the Sheet's own
  // restore targets a detached node. When the library closes, focus goes back to the menu Customize is in.
  const moreRef = useRef(null)
  const wasFinding = useRef(false)
  useEffect(() => {
    if (wasFinding.current && !findingLayouts) moreRef.current?.focus()
    wasFinding.current = findingLayouts
  }, [findingLayouts])

  const { data, error: loadError, isLoading, mutate } = useSWR(
    id ? tradeUrl(id) : null,
    fetcher,
    { revalidateOnFocus: false, shouldRetryOnError: false },
  )
  // ⛔ A save is written back with this one, never with useSWR's own `mutate`: that one writes into the trade on screen by then (lib/tradeSaves.js).
  const { mutate: everywhere } = useSWRConfig()
  const trade = withOpenChanges(id, data?.trade || null)
  const brokerActivities = data?.brokerActivities || []

  const { trades } = useJ2Trades()
  const { accountId } = useJ2SelectedAccount()
  const { settings } = useJ2Settings()
  // The setups and tags on offer are those of the trade's own account, whichever is chosen above. Where that account cannot be read, or is
  // gone, those of the one chosen: "No tags yet" was no answer to a read that had failed.
  const its = trade?.accountId && trade.accountId !== accountId ? trade.accountId : null
  const { data: itsSettings, error: itsError } = useSWR(its ? `/api/j2/accounts/${its}/settings` : null, fetcher, { revalidateOnFocus: false, shouldRetryOnError: false })
  const words = its && (itsSettings || !itsError) ? itsSettings : settings
  const isPaid = useIsPaid()
  const { prefs } = usePreferences()

  // Deterministic AI-suggested tags (P6-4). Skip the fetch when the flag is off.
  const tagSuggestOn = useFeatureFlag('tagSuggest')
  const { suggestions: tagSuggestions } = useTagSuggestions(tagSuggestOn ? id : null)

  // Fire-and-forget page-open telemetry per trade viewed. Keyed on `id` (not
  // []) so prev/next browsing — which changes the param without remounting —
  // counts each trade opened, matching the "trade-page opens per session" goal.
  useEffect(() => {
    if (!id) return
    fetch('/api/j2/telemetry', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify({ event: 'trade_page_open' }),
    }).catch(() => {})
  }, [id])

  // The note in the box follows the trade: another one, and this one when it was changed elsewhere and nothing is being written here.
  // ⛔ Words the server does not have yet count as the trade's note. Compared with what is stored, taking them out again before the answer
  // came was "nothing changed": it was not sent, and the answer put them back.
  const held = trade ? unsentNote(trade.id) ?? (trade.notes || '') : ''
  if (trade && (note.of !== trade.id || note.from !== held)) {
    setNote({ of: trade.id, from: held, text: note.of !== trade.id ? held : typedOn(held, note.from, note.text) })
  }
  const stopOpen = !!trade && stopForm?.of === trade.id

  // The trade before and the one after: as the list it was opened from stood (TradesTable.jsx hands it over), else those the filter in the
  // address names, in the log's own order.
  const walk = location.state?.walk
  const { prevId, nextId } = useMemo(() => {
    if (Array.isArray(walk)) return neighborIds(walk, id)
    const scope = scopeFromSearchParams(searchParams)
    return neighborIds((trades || []).filter((t) => tradeInScope(t, scope)).sort(closedLast).map((t) => String(t.id)), id)
  }, [walk, trades, searchParams, id])

  const go = useCallback(
    (targetId) => {
      if (targetId) navigate(`/journal-2-0/trade/${targetId}${location.search}`, { state: walk ? { walk } : null })
    },
    [navigate, location.search, walk],
  )

  // Keyboard: j/ArrowRight → next, k/ArrowLeft → prev, Esc → back. Not while typing, not for a key something on the page
  // has already used (a menu, the chart), and not while any window, menu or list is open over the page: an arrow key in a
  // list of choices must not change the trade under it, and Esc closes that window, not the page. What is open is asked as
  // the key goes DOWN: a menu that closes on Esc is gone by the time the key gets here, and the page was left together with
  // the account list or the chart's type menu (2026-12-29).
  useEffect(() => {
    let taken = false
    const drop = registerShortcuts({ 'journal.tradeEscapeGate': () => { taken = isModalOpen() || !!document.querySelector('[role="menu"], [role="listbox"]') } })
    const onKey = (e) => {
      if (taken || e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || customizing || findingLayouts) return
      const tag = (e.target?.tagName || '').toLowerCase()
      if (tag === 'input' || tag === 'textarea' || tag === 'select' || e.target?.isContentEditable) return
      if (e.key === 'Escape') { navigate(-1); return }
      if (e.key === 'ArrowRight' || e.key === 'j') go(nextId)
      else if (e.key === 'ArrowLeft' || e.key === 'k') go(prevId)
    }
    window.addEventListener('keydown', onKey)
    return () => { drop(); window.removeEventListener('keydown', onKey) }
  }, [prevId, nextId, go, navigate, customizing, findingLayouts])

  // A setup, a stop, a tag. Answers whether it was saved; one that was not is said at its field.
  const patchTrade = useCallback(async (change) => {
    const field = Object.keys(change)[0]
    setNotSaved(null)
    const saved = await saveTrade(id, change, everywhere)
    if (!saved) setNotSaved({ id, field })
    return saved
  }, [id, everywhere])

  // The note saves itself: when the box is left, when the window goes into the background, and when the page is. ⛔ The last one in an
  // effect's cleanup, never by blur alone: taking a focused box off the page fires none, and Previous / Next reuse this page while an
  // iPhone keeps the box focused through a tap on a button. A cleanup runs before the effect that moves the ref on, so it still holds the
  // trade being left. What did not get through by then is said in the app's own message, and the trade opens with it the next time.
  const noteRef = useRef(null)
  useEffect(() => { noteRef.current = trade ? { ...note, symbol: trade.symbol, stored: trade.notes || '' } : null })
  const sendNote = useCallback((of, text, symbol, stored, from) => saveTradeNote(of, text, everywhere, stored, from).then((saved) => {
    if (noteRef.current?.of !== of) { if (!saved) showAppToast(`Your note on ${symbol} was not saved. Open the trade to try again.`); return }
    setNotSaved((was) => (saved ? (was?.field === 'notes' ? null : was) : { id: of, field: 'notes' }))
    if (saved === 'both') setSaid('This note was also changed on another device. It now holds both.')
  }), [everywhere])
  const saveNote = useCallback(() => {
    const { of, from, text, symbol, stored } = noteRef.current || {}
    if (!of || (text === from && (unsentNote(of) === null || noteOnItsWay(of)))) return      // nothing new, and nothing left to send again
    setNote((now) => (now.of === of ? { ...now, from: text } : now))
    sendNote(of, text, symbol, stored, from)
  }, [sendNote])
  useEffect(() => {
    const onHide = () => { if (document.visibilityState === 'hidden') saveNote() }
    document.addEventListener('visibilitychange', onHide)
    return () => {
      document.removeEventListener('visibilitychange', onHide)
      saveNote()
      noteRef.current = null
    }
  }, [id, saveNote])
  const [shown, symbol] = [trade?.id ?? null, trade?.symbol]
  useEffect(() => {      // it did not get through the last time
    const words = shown && unsentNote(shown)
    if (words != null) sendNote(shown, words, symbol)
  }, [shown, symbol, sendNote])

  // Opened from a link, it goes back to the trade log with the filters the address carries. A deleted trade's page is left the same way.
  // Only the filter of the Trades page goes back, whose address names its part (`seg`). A board's own is there for the trades before and after,
  // in days that end today: handed back tomorrow, "90 days" would be two fixed dates on every board, and no new trade would count any more.
  const log = { to: `/journal?j2tab=journal${searchParams.has('seg') ? `&${location.search.slice(1)}` : ''}`, label: 'Trades' }
  const { to: wayBack } = useWayBack(log)
  const back = <BackLink fallback={log} />

  if (isLoading && !data) {
    return (
      <div className={p.page} data-framed={framed}>
        <div className={p.top}>{back}</div>
        <header className={p.head}><SkeletonLine width="110px" height={24} /></header>
        <SkeletonLine width="100%" height={78} />
        <SkeletonLine width="100%" height={onPhone ? 300 : 420} />
      </div>
    )
  }

  if (!trade) {
    const unread = !!id && loadError && loadError.status !== 404
    return (
      <div className={p.page} data-framed={framed}>
        <div className={p.top}>{back}</div>
        {unread ? <LoadFailed what="this trade" error={loadError} onRetry={() => mutate()} /> : (
          <p className={p.text}>
            {!id ? 'No trade selected.'
              : 'This trade isn’t available. It may have been deleted, or it is an option strategy: those open from the trade log.'}
          </p>
        )}
      </div>
    )
  }

  // P2 excursion — camelCase dict from the trade-detail endpoint (Task 5), or
  // null when the nightly job hasn't computed it yet.
  const excursion = data?.excursion || null
  const out = outcomeModel(trade, excursion)
  const chart = buildTradeMarkers(trade, tf, excursion, ink, isPrivate)
  // The markers' own reading of "a date and no time" (tradePageModel): such a fill has no bar on an intraday chart, so
  // its arrow is not drawn there, and the page says why. On a daily chart nothing is missing.
  const arrowsHeldBack = INTRADAY.has(tf) && hasDateOnlyFill(trade)
  const noBars = excursion?.dataQuality === 'insufficient'
  const addTag = (field, tag) => {
    const cur = trade[field] || []
    if (!cur.includes(tag)) patchTrade({ [field]: [...cur, tag] })
  }
  const mistakes = words ? words.mistakeTags || [] : null      // null: still being read
  const emotions = words ? words.emotionTags || [] : null
  const noTags = words && !mistakes.length && !emotions.length && !trade.mistakeTags?.length && !trade.emotionTags?.length
  // The settings that open are those of the account chosen.
  const addSome = its && accountId
    ? 'Switch to this trade’s account to add some.'
    : openSettings && <button type="button" className={p.link} onClick={openSettings}>Add some</button>
  const setups = words?.setups || []
  const setupChoices = [{ value: '', label: 'No setup' }, ...(trade.setup && !setups.includes(trade.setup) ? [trade.setup] : []).concat(setups).map((v) => ({ value: v, label: v }))]

  // One form for a stop that is missing and for one that is not right. ⛔ It stays open, with what was typed, until the answer is in: it used
  // to close at once, and a save that failed said "Nothing is lost" over an empty field.
  const hasStop = isStop(Number(trade.originalStop), Number(trade.entryPrice))
  const openStop = () => setStopForm({ of: trade.id, text: hasStop ? String(trade.originalStop) : '' })
  const closeStop = () => { setStopForm(null); if (failed === 'originalStop') setNotSaved(null) }
  const submitStop = async (e) => {
    e.preventDefault()
    const now = (change) => setStopForm((was) => (was?.of === trade.id ? change(was) : was))      // another trade may be open by the time it is answered
    const wrong = (words) => now((was) => ({ ...was, wrong: words }))
    const v = Number(stopForm.text)
    if (!Number.isFinite(v) || v <= 0) { wrong('Enter a stop price above 0.'); return }
    // One at the entry price is stored for "no stop", so saving it would leave the same dash; one on the wrong side the server
    // refuses. Say why here instead, in the words of the form that logs a trade.
    const entry = Number(trade.entryPrice)
    if (!isStop(v, entry)) { wrong('The stop has to differ from the entry price.'); return }
    if (trade.side === 'Long' ? v > entry : v < entry) { wrong(trade.side === 'Long' ? 'On a long trade the stop goes below the entry.' : 'On a short trade the stop goes above the entry.'); return }
    now((was) => ({ ...was, wrong: null, saving: true }))
    const saved = await patchTrade({ originalStop: v })
    now((was) => (saved ? null : { ...was, saving: false }))
  }

  // The sections after the head, from the page layout (P4a). With the layouts switch off the list
  // is DEFAULT_LAYOUT's; with it on, the member's saved trade layout
  // decides which sections show and in what order. Each closes over the page's state, so no state moves with it.
  const layout = pageLayoutsEnabled() ? normalizeLayout(prefs?.[LAYOUT_PREF]) : DEFAULT_LAYOUT
  const panels = resolvePanels(layout, 'trade').filter((x) => x.shown)
  const render = {
    outcome: () => (
      <section className={p.card} aria-label="Result" data-testid="trade-outcome-grid">
        <div className={`${p.figures} ${p.lead}`}>
          <Figure name="Net P&L">
            <Signed n={out.netPnl} big data-private>{moneySigned(out.netPnl)}</Signed>{' '}
            <Signed n={out.pnlPct}>{percent(out.pnlPct, { dp: 2, signed: true })}</Signed>
          </Figure>
          <Figure name="R-multiple">
            {out.noStop ? <NoFigure why="No stop was logged, so there is no risk to measure by." /> : <Signed n={out.r}>{out.rLabel.replace(/^R: /, '')}</Signed>}{' '}
            {!stopOpen && (out.noStop
              ? <button type="button" className={`${p.btn} ${styles.addStop}`} onClick={openStop}>+ Add stop</button>
              : <button type="button" className={`${p.link} ${styles.changeStop}`} onClick={openStop}>Change stop</button>)}
          </Figure>
          <Figure name="Held">{out.holdLabel}</Figure>
          <Figure name="Exit efficiency" title={out.exitEfficiency != null ? EFFICIENCY_IS : undefined}>
            {out.exitEfficiency != null ? percent(out.exitEfficiency, { isRatio: true, dp: 0 })
              : <NoFigure why={!excursion ? WHY.later : noBars ? WHY.noBars : excursion.dataQuality === 'underlying' ? WHY.underlying : WHY.neverUp} />}
          </Figure>
          <Figure name="True R" title={out.trueR != null ? TRUE_R_IS : undefined}>
            {out.trueR != null ? <Signed n={out.trueR}>{`${out.trueR >= 0 ? '+' : ''}${out.trueR.toFixed(2)}R`}</Signed>
              : <NoFigure why={!excursion ? WHY.later : noBars ? WHY.noBars : WHY.neverDown} />}
          </Figure>
        </div>
        {stopOpen && (
          <form className={styles.stopForm} noValidate onSubmit={submitStop}>
            <label htmlFor="trade-stop">Your stop when you entered</label>
            <input id="trade-stop" type="number" step="0.01" min="0" inputMode="decimal" className={styles.stopInput} value={stopForm.text}
              onChange={(e) => { const text = e.target.value; setStopForm((was) => ({ ...was, text })) }} onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); if (!stopForm.saving) closeStop() } }} autoFocus />
            <button type="submit" className={p.btn} disabled={stopForm.saving}>{stopForm.saving ? 'Saving…' : 'Save'}</button>
            <button type="button" className={p.btn} onClick={closeStop} disabled={stopForm.saving}>Cancel</button>
            {stopForm.wrong && <span className={p.wrong} role="alert">{stopForm.wrong}</span>}
          </form>
        )}
        {failed === 'originalStop' && !stopForm?.wrong && <NotSaved />}
      </section>
    ),

    chart: () => (
      <div className={p.chart} data-testid="trade-chart">
        <div className={p.chartBox}>
          {/* ChartPane is the SAME chart /charts renders — identity row, session
              toggle, clock, canonical timeframe bar, settings gear. `tfCodes`
              locks the bar to this page's five codes; `onSymbolChange` is omitted so the identity row is a
              static label, not a search box — this chart is THIS trade's symbol.
              `stored={null}` with no `onStore` = the user's own chart everywhere.
              hideJournalOverlay: this page draws ITS trade's markers via the
              markers/priceLines props; the auto j2 overlay (every trade on the
              symbol) would otherwise duplicate this trade + add unrelated ones. */}
          <Suspense fallback={<div className={p.chartWait}>Loading chart…</div>}>
            <ChartPane
              sym={trade.symbol}
              tf={tf}
              onTfChange={setTf}
              stored={null}
              tfCodes={TF_CODES}
              stockChartProps={{
                height: '100%',
                markers: chart.markers,
                priceLines: chart.priceLines,
                entryDate: trade.entryDate,
                exitDate: trade.exitDate,
                liveUpdates: false,
                showDrawingTools: false,
                hideJournalOverlay: true,
                // The page names the symbol just above, and the big faded name lay over the candles and the arrows' words.
                hideWatermark: true,
                // On a phone the averages and the range buttons covered the arrows this chart is here to show.
                hideLegend: onPhone,
                hideScaleToggle: onPhone,
                // Room over the highest candle for the price line and the averages: a sell arrow's words were drawn
                // under them. The member's own top margin still wins.
                ...(onPhone ? {} : { priceScaleTopMargin: 0.42 }),
                ...(onPhone ? { showRangeSelector: false } : {}),
              }}
            />
          </Suspense>
        </div>
        {arrowsHeldBack && <p className={p.chartNote}>This trade was logged without times, so its arrows show on the daily and weekly charts.</p>}
      </div>
    ),

    /* Plan vs execution (dark behind notebook_plan_grading_enabled; renders nothing while off). The setup chip writes
       through the same PATCH. */
    planGrade: () => planGradingEnabled() && (
      <Suspense fallback={null}>
        <PlanGradeCard
          key={trade.id}
          tradeId={trade.id}
          trade={trade}
          onTagSetup={(setup) => patchTrade({ setup })}
          onOpenNote={(noteId) => navigate(`/journal?j2tab=notebook&note=${encodeURIComponent(noteId)}`)}
        />
      </Suspense>
    ),

    story: () => (
      <section className={p.card} aria-labelledby="trade-story">
        <h2 id="trade-story" className={p.title}>Notes and tags</h2>
        <div className={p.fields}>
          <Field label="Setup">
            <ChoiceMenu ariaLabel="Setup" value={trade.setup || ''} options={setupChoices} onChange={(v) => patchTrade({ setup: v || null })} />
            {failed === 'setup' && <NotSaved />}
          </Field>

          {/* This setup's own rules, ticked for this trade (P5-A4). Nothing where there is nothing to tick. */}
          <AdherenceChecklist key={trade.id} trade={trade} settings={accountId ? words : settings} />

          {/* Accepting a suggested tag is the SAME write as picking it below. */}
          <TagSuggestions
            suggestions={tagSuggestions}
            currentMistakes={trade.mistakeTags || []}
            currentEmotions={trade.emotionTags || []}
            onAcceptMistake={(tag) => addTag('mistakeTags', tag)}
            onAcceptEmotion={(tag) => addTag('emotionTags', tag)}
          />

          {noTags ? (
            <Field label="Tags">
              <p className={`${p.quiet} ${styles.noTags}`}>You have no mistake or feeling tags yet. {addSome}</p>
            </Field>
          ) : [['Mistakes', 'mistakeTags', mistakes], ['Feelings', 'emotionTags', emotions]].map(([label, field, available]) => (
            <Field key={field} label={label}>
              <TagChipPicker label={label} available={available} selected={trade[field] || []} onChange={(next) => patchTrade({ [field]: next })} placeholder={addSome && <>No tags yet. {addSome}</>} />
              {failed === field && <NotSaved />}
            </Field>
          ))}

          <Field label="Notes" htmlFor="trade-notes">
            <textarea
              id="trade-notes"
              aria-label="Notes"
              className={p.area}
              rows={4}
              value={note.text}
              onChange={(e) => { const text = e.target.value; setNote((n) => ({ ...n, text })) }}
              onBlur={saveNote}
              placeholder="Why you took it, what happened, what you would do differently"
            />
            {failed === 'notes' && <NotSaved />}
          </Field>

          <Field label="Screenshots" data-trade-screenshots-mount="">
            <TradeScreenshots key={id} tradeId={id} />
          </Field>
        </div>
      </section>
    ),

    linkedNotes: () => trade.id != null && <LinkedNotesPanel tradeRef={String(trade.id)} tradeRefType="equity_trade" />,

    executions: () => (
      <Fold title="Executions" testId="trade-executions">
        {brokerActivities.length > 0 ? (
          <>
            <table className={p.table}>
              <thead>
                <tr><th>Type</th><th>Shares</th><th>Price</th><th>Date</th></tr>
              </thead>
              <tbody>
                {brokerActivities.map((a) => (
                  <tr key={a.id}>
                    <td>{a.activityType || '—'}</td>
                    <td>{a.units != null ? <span data-private>{a.units}</span> : '—'}</td>
                    <td>{a.price != null ? /* privacy: price */ money(a.price) : '—'}</td>
                    <td>{dateWord(a.occurredAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className={`${p.quiet} ${styles.tableNote}`}>From your broker’s own record, matched by symbol and dates.</p>
          </>
        ) : (
          <table className={p.table}>
            <thead>
              <tr><th>Type</th><th>Shares</th><th>Price</th><th>Date</th></tr>
            </thead>
            <tbody>
              <tr>
                <td>Entry</td>
                <td>{trade.shares != null ? <span data-private>{trade.shares}</span> : '—'}</td>
                <td>{/* privacy: price */ money(trade.entryPrice)}</td>
                <td>{dateWord(trade.entryDate)}</td>
              </tr>
              <tr>
                <td>Exit</td>
                <td>{trade.shares != null ? <span data-private>{trade.shares}</span> : '—'}</td>
                <td>{/* privacy: price */ money(trade.exitPrice)}</td>
                <td>{dateWord(trade.exitDate)}</td>
              </tr>
            </tbody>
          </table>
        )}
      </Fold>
    ),

    beforeAfter: () => notebookFlag('notebook_visual_playbook_enabled') === true && trade.id != null && (
      <Suspense fallback={null}>
        <TradeBeforeAfter tradeId={trade.id} />
      </Suspense>
    ),

    // One per trade: a review still being written when the member moves on is not the next trade's.
    review: () => isPaid && <TradeReview key={trade.id} trade={trade} accountId={accountId} className={p.card} askingClass={p.line} />,

    /* The market as it stood at the fill, frozen on that day: the SAME row the position page showed (the backend key is
       symbol + entry day, not an id), so it stays after the trade closes. Dark behind notebook_entry_context_enabled. */
    entryContext: () => trade.id != null && <EntryContextCard kind="trade" id={trade.id} />,
  }

  return (
    <div className={p.page} data-framed={framed}>
      <div className={p.top}>
        {back}
        <div className={p.acts}>
          <button type="button" className={p.act} onClick={() => go(prevId)} disabled={!prevId} aria-label="Previous trade" title="Previous trade (K)">
            <UIcon name="chevronLeft" size={14} gold={false} />
          </button>
          <button type="button" className={p.act} onClick={() => go(nextId)} disabled={!nextId} aria-label="Next trade" title="Next trade (J)">
            <UIcon name="chevronRight" size={14} gold={false} />
          </button>
        </div>
      </div>

      <header className={p.head}>
        {/* Lane KEYS3 (Q6): where keyboard focus lands after a move to this page
            (lib/routeFocus.jsx). The page's actions are the next stops; the back link and
            Previous / Next are behind it. Focusable by script only. */}
        <h1 className={p.name} tabIndex={-1} data-route-landing="">{trade.symbol}</h1>
        <span className={p.words}>
          {trade.side && <span>{trade.side}</span>}
          {trade.result && <span>{trade.result}</span>}
        </span>
        <div className={p.acts}>
          <ReplayButton trade={trade} />
          <ResearchMenu symbol={trade.symbol} from="trade" fromId={trade.id} className={p.act}><span className={p.actWord}>Research</span></ResearchMenu>
          <TradeMoreMenu trade={trade} tf={tf} onSaid={setSaid} onDeleted={() => navigate(wayBack, { replace: true })} buttonRef={moreRef} className={p.act}
            onCustomize={pageLayoutsEnabled() ? () => setCustomizing(true) : null} />
        </div>
      </header>

      {panels.map((x) => <Fragment key={x.id}>{render[x.id]?.()}</Fragment>)}

      {customizing && (
        <PageLayoutEditorSlot
          page="trade"
          onClose={() => setCustomizing(false)}
          onSaved={() => setSaid('Layout saved.')}
          onFindLayouts={findLayouts}
        />
      )}
      <LayoutLibraryDoor open={findingLayouts} onClose={() => setFindingLayouts(false)} />
      <Toast message={said} onDismiss={() => setSaid(null)} />
    </div>
  )
}
