/**
 * One closed trade's own page, /journal-2-0/trade/:id.
 *
 *   the head      the way back and ‹ ›, then the symbol, its side and result, Replay, Research and one "…" menu
 *                 (save it, share it, customize this page)
 *   the panels    in the member's own order (lib/pageLayouts.js): the result, the chart, plan vs execution, notes and
 *                 tags, linked notes, executions, before and after, the Compass review, the market at entry
 *   the keys      j / → and k / ← walk the trades the log's filters show; Esc goes back
 *
 * A card with nothing to say is one quiet line, and what is seldom read is folded (components/pageParts.jsx).
 */

import { Fragment, useCallback, useEffect, useMemo, useRef, useState, Suspense } from 'react'
import { Link, useNavigate, useLocation, useOutletContext, useParams, useSearchParams } from 'react-router-dom'
import useSWR, { useSWRConfig } from 'swr'
import { useTradeInk } from '../../lib/tradeInk'
import { closedLast } from '../../lib/tradeLog'
import { SkeletonLine } from '../../../../components/Skeleton'
import useJ2Trades from '../../hooks/useJ2Trades'
import lazyChunk from '../../lib/lazyChunk'
import { invalidateJournal } from '../../lib/invalidateJournal'
import useJ2SelectedAccount from '../../hooks/useJ2SelectedAccount'
import useJ2Settings from '../../hooks/useJ2Settings'
import useTradeReview from '../../hooks/useTradeReview'
import TradeReviewCard from '../TradeReviewCard'
import TagChipPicker from '../TagChipPicker'
import { filtersFromSearchParams } from '../../hooks/useJ2Filters'
import { money, moneySigned, percent, dateWord } from '../../../../lib/journal-2-0'
import { useIsPaid } from '../../../../context/AuthContext'
import UIcon from '../../../../components/ui/UIcon'
import ChoiceMenu from '../../../../components/chart/ChoiceMenu'
import { useIsPhone } from '../../../../hooks/useBreakpoint'
import { isModalOpen } from '../../../../utils/modalOpen'
import { useFeatureFlag } from '../../featureFlags'
import { outcomeModel, buildTradeMarkers, hasDateOnlyFill, neighborIds } from './tradePageModel'
import TradeScreenshots from './TradeScreenshots'
import AdherenceChecklist from './AdherenceChecklist'
import TagSuggestions from './TagSuggestions'
import TradeMoreMenu from './TradeMoreMenu'
import BackLink from '../BackLink'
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

async function patchJson(url, body) {
  const res = await fetch(url, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'include',
    body: JSON.stringify(body),
  })
  if (!res.ok) {
    let msg = `${res.status}`
    try { const j = await res.json(); if (j?.detail) msg = j.detail } catch { /* non-JSON */ }
    throw new Error(msg)
  }
  return res.json()
}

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

export default function TradeDetailPage() {
  const ink = useTradeInk()   // its marks on the chart
  const onPhone = useIsPhone()
  const { id } = useParams()
  const navigate = useNavigate()
  const location = useLocation()
  const [searchParams] = useSearchParams()
  const { openSettings } = useOutletContext() || {}

  const [tf, setTf] = useState('D')
  const [notesDraft, setNotesDraft] = useState('')
  const [addingStop, setAddingStop] = useState(false)
  const [stopInput, setStopInput] = useState('')
  const [stopError, setStopError] = useState(null)
  const [failed, setFailed] = useState(null)      // the field whose last change did not save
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
    id ? `/api/j2/trades/${encodeURIComponent(id)}` : null,
    fetcher,
    { revalidateOnFocus: false, shouldRetryOnError: false },
  )
  const { mutate: everywhere } = useSWRConfig()
  const trade = data?.trade || null
  const brokerActivities = data?.brokerActivities || []

  const { trades } = useJ2Trades()
  const { accountId } = useJ2SelectedAccount()
  const { settings } = useJ2Settings()
  const isPaid = useIsPaid()
  const { prefs } = usePreferences()

  // Deterministic AI-suggested tags (P6-4). Skip the fetch when the flag is off.
  const tagSuggestOn = useFeatureFlag('tagSuggest')
  const { suggestions: tagSuggestions } = useTagSuggestions(tagSuggestOn ? id : null)

  const {
    review, isLoading: reviewLoading,
    generate: generateReview,
    regenerate: regenerateReview,
    feedback: reviewFeedback,
    forget: forgetReview,
    reset: resetReview,
    error: reviewError,
  } = useTradeReview(accountId)
  useEffect(() => { resetReview() }, [id, resetReview])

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

  // Seed / reset per-trade local drafts when the LOADED trade changes — keyed
  // on trade?.id (not the route id) so notes populate once the async fetch
  // resolves, and reseed on prev/next navigation. An optimistic PATCH keeps the
  // same trade.id, so it never clobbers the user's in-progress edit.
  useEffect(() => {
    setNotesDraft(trade?.notes || '')
    setAddingStop(false)
    setStopInput('')
    setStopError(null)
    setFailed(null)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [trade?.id])

  // Neighbors honor the SAME URL filters the table linked with.
  const filters = useMemo(() => filtersFromSearchParams(searchParams), [searchParams])
  const { prevId, nextId } = useMemo(
    () => neighborIds([...(trades || [])].sort(closedLast), filters, id),      // in the log's own order
    [trades, filters, id],
  )

  const go = useCallback(
    (targetId) => {
      if (targetId) navigate(`/journal-2-0/trade/${targetId}${location.search}`)
    },
    [navigate, location.search],
  )

  // Keyboard: j/ArrowRight → next, k/ArrowLeft → prev, Esc → back. Not while typing, not for a key something on the page
  // has already used (a menu, the chart), and not while any window, menu or list is open over the page: an arrow key in a
  // list of choices must not change the trade under it, and Esc closes that window, not the page.
  useEffect(() => {
    const onKey = (e) => {
      if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || customizing || findingLayouts) return
      const tag = (e.target?.tagName || '').toLowerCase()
      if (tag === 'input' || tag === 'textarea' || tag === 'select' || e.target?.isContentEditable) return
      if (isModalOpen() || document.querySelector('[role="menu"], [role="listbox"]')) return
      if (e.key === 'Escape') { navigate(-1); return }
      if (e.key === 'ArrowRight' || e.key === 'j') go(nextId)
      else if (e.key === 'ArrowLeft' || e.key === 'k') go(prevId)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [prevId, nextId, go, navigate, customizing, findingLayouts])

  // Optimistic PATCH: write local override immediately, reconcile from the
  // server's recomputed trade, roll back to server truth on error. Answers whether it saved.
  const patchTrade = useCallback(
    async (patch) => {
      setFailed(null)
      mutate((cur) => (cur ? { ...cur, trade: { ...cur.trade, ...patch } } : cur), { revalidate: false })
      try {
        const updated = await patchJson(`/api/j2/trades/${encodeURIComponent(id)}`, patch)
        mutate((cur) => (cur ? { ...cur, trade: updated } : cur), { revalidate: false })
        // A setup, a stop, a tag is in the log and in the numbers of every board. A note is in none of them.
        if (!('notes' in patch)) invalidateJournal(everywhere)
        return true
      } catch (e) {
        console.error('Failed to save trade change:', e)
        setFailed(Object.keys(patch)[0])
        mutate()  // revalidate → server truth
        return false
      }
    },
    [id, mutate, everywhere],
  )

  // Seam 12 fix (Journal / Trade Lifecycle Convergence V1): a confirmed
  // data-loss bug — the Notes textarea previously flushed ONLY on blur, so
  // navigating away (Full research/Ask the UCT Agent/Compare, the back link, browser
  // back) while an edit was uncommitted silently discarded it. Removing a
  // focused element from the DOM does not reliably fire `blur` first, so
  // onBlur alone is not a safety net for unmount — this ref-backed cleanup
  // effect is. The ref (not the raw closed-over values) is required because
  // a cleanup registered with an empty dependency array only ever sees the
  // values captured at mount unless read through a ref kept current on every
  // render. It runs on unmount AND when `id` changes: Previous / Next reuse
  // this page, the reseed effect above replaces the draft, and an iPhone keeps
  // the box focused through a tap on a button, so no blur saves it first. A
  // cleanup runs before the effect that updates the ref, so it still holds the
  // trade being left. `id: null` while a trade loads: no draft belongs to it.
  const notesFlushRef = useRef({ draft: '', saved: '', id: null })
  useEffect(() => {
    notesFlushRef.current = { draft: notesDraft, saved: trade?.notes || '', id: trade ? id : null }
  })
  useEffect(() => () => {
    const { draft, saved, id: flushId } = notesFlushRef.current
    if (flushId && draft !== saved) {
      patchJson(`/api/j2/trades/${encodeURIComponent(flushId)}`, { notes: draft }).catch(() => {})
    }
  }, [id])

  // Opened from a link, it goes back to the trade log with the filters the address carries.
  const back = <BackLink fallback={{ to: `/journal?j2tab=journal${location.search ? `&${location.search.slice(1)}` : ''}`, label: 'Trades' }} />

  if (isLoading && !data) {
    return (
      <div className={p.page}>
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
      <div className={p.page}>
        <div className={p.top}>{back}</div>
        <p className={p.text} role={unread ? 'alert' : undefined}>
          {!id ? 'No trade selected.' : unread ? (
            <>This trade could not be loaded. Nothing about it has changed.{' '}
              <button type="button" className={p.link} onClick={() => mutate()}>Retry</button></>
          ) : 'This trade isn’t available. It may have been deleted, or it is an option strategy: those open from the trade log.'}
        </p>
      </div>
    )
  }

  // P2 excursion — camelCase dict from the trade-detail endpoint (Task 5), or
  // null when the nightly job hasn't computed it yet.
  const excursion = data?.excursion || null
  const out = outcomeModel(trade, excursion)
  const chart = buildTradeMarkers(trade, tf, excursion, ink)
  // The markers' own reading of "a date and no time" (tradePageModel): such a fill has no bar on an intraday chart, so
  // its arrow is not drawn there, and the page says why. On a daily chart nothing is missing.
  const arrowsHeldBack = INTRADAY.has(tf) && hasDateOnlyFill(trade)
  const noBars = excursion?.dataQuality === 'insufficient'
  const addTag = (field, tag) => {
    const cur = trade[field] || []
    if (!cur.includes(tag)) patchTrade({ [field]: [...cur, tag] })
  }
  const mistakes = settings?.mistakeTags || []
  const emotions = settings?.emotionTags || []
  const noTags = settings && !mistakes.length && !emotions.length && !trade.mistakeTags?.length && !trade.emotionTags?.length
  const setups = settings?.setups || []
  const setupChoices = [{ value: '', label: 'No setup' }, ...(trade.setup && !setups.includes(trade.setup) ? [trade.setup] : []).concat(setups).map((v) => ({ value: v, label: v }))]

  const closeStop = () => { setAddingStop(false); setStopInput(''); setStopError(null) }
  const submitStop = (e) => {
    e.preventDefault()
    const v = Number(stopInput)
    if (!Number.isFinite(v) || v <= 0) { setStopError('Enter a stop price above 0.'); return }
    // A stop equal to entry is the "no stop logged" sentinel (R stays null), so
    // saving it would silently leave the same dash. Say why instead.
    if (trade.entryPrice != null && v === Number(trade.entryPrice)) { setStopError('The stop has to differ from the entry price.'); return }
    patchTrade({ originalStop: v })
    closeStop()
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
            {!out.noStop ? <Signed n={out.r}>{out.rLabel.replace(/^R: /, '')}</Signed> : (
              <>
                <NoFigure why="No stop was logged, so there is no risk to measure by." />
                {!addingStop && <button type="button" className={`${p.btn} ${styles.addStop}`} onClick={() => setAddingStop(true)}>+ Add stop</button>}
              </>
            )}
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
        {addingStop && (
          <form className={styles.stopForm} noValidate onSubmit={submitStop}>
            <label htmlFor="trade-stop">Your stop when you entered</label>
            <input id="trade-stop" type="number" step="0.01" min="0" inputMode="decimal" className={styles.stopInput} value={stopInput}
              onChange={(e) => setStopInput(e.target.value)} onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); closeStop() } }} autoFocus />
            <button type="submit" className={p.btn}>Save</button>
            <button type="button" className={p.btn} onClick={closeStop}>Cancel</button>
            {stopError && <span className={p.wrong} role="alert">{stopError}</span>}
          </form>
        )}
        {failed === 'originalStop' && <NotSaved />}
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
          <AdherenceChecklist trade={trade} settings={settings} />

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
              <p className={`${p.quiet} ${styles.noTags}`}>You have no mistake or emotion tags yet.{openSettings && <> <button type="button" className={p.link} onClick={openSettings}>Add some</button></>}</p>
            </Field>
          ) : [['Mistakes', 'mistakeTags', mistakes], ['Emotions', 'emotionTags', emotions]].map(([label, field, available]) => (
            <Field key={field} label={label}>
              <TagChipPicker label={label} available={available} selected={trade[field] || []} onChange={(next) => patchTrade({ [field]: next })} />
              {failed === field && <NotSaved />}
            </Field>
          ))}

          <Field label="Notes" htmlFor="trade-notes">
            <textarea
              id="trade-notes"
              aria-label="Notes"
              className={p.area}
              rows={4}
              value={notesDraft}
              onChange={(e) => setNotesDraft(e.target.value)}
              onBlur={() => { if ((notesDraft || '') !== (trade.notes || '')) patchTrade({ notes: notesDraft }) }}
              placeholder="Why you took it, what happened, what you would do differently"
            />
            {failed === 'notes' && <NotSaved />}
          </Field>

          <Field label="Screenshots" data-trade-screenshots-mount="">
            <TradeScreenshots tradeId={id} />
          </Field>
        </div>
      </section>
    ),

    linkedNotes: () => trade.id != null && <LinkedNotesPanel tradeRef={String(trade.id)} tradeRefType="equity_trade" />,

    executions: () => (
      <Fold title="Executions" testId="trade-executions">
        {trade.source === 'broker' && brokerActivities.length > 0 ? (
          <>
            <table className={p.table}>
              <thead>
                <tr><th>Type</th><th>Shares</th><th>Price</th><th>Date</th></tr>
              </thead>
              <tbody>
                {brokerActivities.map((a) => (
                  <tr key={a.id}>
                    <td>{a.activityType || '—'}</td>
                    <td>{a.units != null ? a.units : '—'}</td>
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
                <td>{trade.shares != null ? trade.shares : '—'}</td>
                <td>{/* privacy: price */ money(trade.entryPrice)}</td>
                <td>{dateWord(trade.entryDate)}</td>
              </tr>
              <tr>
                <td>Exit</td>
                <td>{trade.shares != null ? trade.shares : '—'}</td>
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

    review: () => isPaid && (
      <section className={`${p.card} ${!review && !reviewLoading ? p.line : ''}`} aria-labelledby="trade-review">
        <h2 id="trade-review" className={p.title}>Compass review</h2>
        {!review && !reviewLoading ? (
          <>
            <p className={p.quiet}>What went right, what went wrong and what to try next.</p>
            <button type="button" className={p.btn} onClick={() => trade.id && generateReview(trade.id)} disabled={!trade.id}>
              <UIcon name="compass" size={13} gold={false} />Review this trade
            </button>
          </>
        ) : (
          <TradeReviewCard
            review={review}
            isLoading={reviewLoading}
            onFeedback={(v) => review && reviewFeedback(review.id, v)}
            onRegenerate={() => review && regenerateReview(review.id)}
            onForget={() => review && forgetReview(review.id)}
          />
        )}
        {reviewError && <p className={p.wrong} role="alert">{reviewError}</p>}
      </section>
    ),

    /* The market as it stood at the fill, frozen on that day: the SAME row the position page showed (the backend key is
       symbol + entry day, not an id), so it stays after the trade closes. Dark behind notebook_entry_context_enabled. */
    entryContext: () => trade.id != null && <EntryContextCard kind="trade" id={trade.id} />,
  }

  return (
    <div className={p.page}>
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
          <TradeMoreMenu trade={trade} tf={tf} onSaid={setSaid} buttonRef={moreRef} className={p.act}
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
