// One engine widget on a journal board, LIVE: it draws the payload the board's one request brought
// back (useBoardData) with the Notebook's own views, and a click or Enter on a number, bar, point,
// cell or row opens the trades behind it (DrillPanel), and a row of a list of trades opens that trade (oneTrade.js).
// `waits`: the view it is about to draw, for the shape shown until then.
// `hush`: another widget on the board already says why there is nothing, so this one only says that there is nothing.
// `symbols`: its rows are symbols or trades, so a click also goes to the board's chart (lib/boardChart.js).
// A Notebook embed of the same widget is a frozen snapshot; this is not. Nothing here fetches on mount.
import { useContext, useEffect, useRef, useState } from 'react'
import { UNSAFE_NavigationContext } from 'react-router-dom'
import NumberView from '../components/notebook/widgets/builtViews/NumberView'
import TableView from '../components/notebook/widgets/builtViews/TableView'
import TableAlt from '../components/notebook/widgets/builtViews/TableAlt'
import CompareView from '../components/notebook/widgets/builtViews/CompareView'
import BarView from '../components/notebook/widgets/builtViews/BarView'
import LineView from '../components/notebook/widgets/builtViews/LineView'
import ScatterView from '../components/notebook/widgets/builtViews/ScatterView'
import HeatView from '../components/notebook/widgets/builtViews/HeatView'
import ListView from '../components/notebook/widgets/builtViews/ListView'
import ProgressView from '../components/notebook/widgets/builtViews/ProgressView'
import DrillPanel from '../components/notebook/widgets/builtViews/DrillPanel'
import { CoverageNote, Footnotes, HintLink, SmallKey } from '../components/notebook/widgets/builtViews/Counts'
import { LOG_TRADE_HREF, anySmall, anyUntoldSmall, boardModel, tableModelOf } from '../components/notebook/widgets/builtViews/builtModel'
import { LOOKS } from './DayViews'
import { FAILED_SENTENCE, FILTERED_OUT, NOTHING_YET, NOT_APPLIED, unappliedScope } from './boardWords'
import Waiting from './Waiting'
import { lookOf, shapeRows, kindOf } from './widgetLook'
import { setUntaggedAside } from './untagged'
import { boardFormats, boardNotes, boardSentence, setThinAside } from './boardPayload'
import { progressNoticeOf, withoutMoney, wholeDollars } from '../components/notebook/widgets/builtViews/builtModel'
import { keepSide, KEPT_NONE } from './keepSide'
import { isTradeList, tradeOfRow } from './oneTrade'
import usePrivacyOn from '../../../components/a11y/usePrivacyOn'
import { useBoardPick } from '../lib/boardChart'
import s from './Board.module.css'

const ASKS = 'log a trade.'
const VIEWS = {
  number: NumberView, compare: CompareView, table: TableView, bar: BarView, line: LineView,
  scatter: ScatterView, heat: HeatView, list: ListView, progress: ProgressView,
  // A board widget may draw a bar payload its own way (catalogue `look`): upright columns or a calendar heat map.
  ...Object.fromEntries(Object.entries(LOOKS).map(([k, V]) => [`bar:${k}`, V])),
}
// What stands in for each view while its figures are on their way (Waiting.jsx has the shapes).
const WAITS = { compare: 'number', progress: 'number', line: 'chart', scatter: 'chart', heat: 'chart' }
// Views that are a picture of the figures: their shape says as much as their words.
const DRAWN = new Set(['bar', 'line', 'scatter', 'heat'])
// Views that are one or a few figures: each says its own count, so they have no foot line.
const FIGURES = new Set(['number', 'compare', 'progress'])
// Views that fade a figure resting on a small sample; what fading means is said once, in the foot line.
const FADED = new Set(['bar', 'table', 'list'])
// Views that are told how tall their frame is: a chart fills it, rows share it.
const SIZED = new Set(['line', 'bar', 'list', 'table', 'scatter'])
const viewKey = (view, look) => (view === 'bar' && look && Object.hasOwn(VIEWS, `bar:${look}`) ? `bar:${look}` : view)
/** The frame body's own padding (top and bottom), the gap between a widget's blocks, and the least change in the
 *  room worth a re-layout. */
const BODY_PAD = 16
const BLOCK_GAP = 8
const TALL_STEP = 6
/** A figure, its name and the line under it need about this much; a shorter frame (a card two rows tall) draws the figure
 *  smaller and leaves that line to "What this shows" (`data-short`, builtViews.module.css). */
export const SHORT_BODY = 98
/** ...and in one at least this tall the figure's name may take two lines ("Longest win streak"), rather than be cut. */
export const SHORT_TWO_LINES = 64
/** How tall a line chart may be: the frame body's height less its padding and less everything else the widget
 *  draws (legend, notes). The rest is measured, so a widget with long notes keeps them in view. */
export function lineRoom(bodyH, blocks, chartH) {
  const rest = blocks.reduce((a, h) => a + h, 0) + BLOCK_GAP * Math.max(0, blocks.length - 1) - chartH
  return Math.max(0, Math.floor(bodyH - BODY_PAD - Math.max(0, rest)))
}
export default function EngineWidget({ card, asked = null, asTable = false, drillable = true, width, look = null, keep = null, title = null, opts = null, symbols = false, rowName = null, waits = 'number', hush = false }) {
  const toChart = useBoardPick()
  // Read from its context, not through useNavigate: a card is also drawn where there is no router (a board's own window).
  const router = useContext(UNSAFE_NavigationContext)?.navigator || null
  const hide = usePrivacyOn()
  const [drill, setDrill] = useState(null)
  const seq = useRef(0)
  const live = useRef(false)
  useEffect(() => { live.current = true; return () => { live.current = false } }, [])
  const wrap = useRef(null)
  const refocus = useRef(null)
  // The room the frame's body gives a line or bar chart: a line is drawn that tall, and bars share it (up to twice
  // their natural row), instead of leaving a gap under the chart.
  const [room, setRoom] = useState(0)
  const [short, setShort] = useState(null)   // null, or how many lines a figure's name may take
  useEffect(() => {
    const inner = wrap.current
    const body = inner?.parentElement
    if (!body || typeof ResizeObserver !== 'function') return undefined
    const read = () => {
      const tall = body.clientHeight
      setShort(tall > 0 && tall < SHORT_BODY ? (tall < SHORT_TWO_LINES ? 'one' : 'two') : null)
      const svg = inner.querySelector('[data-testid="built-line-view"], [data-testid="built-scatter-view"], [data-testid="built-bar-view"], [data-testid="built-list-view"], [data-testid="built-table-view"]')
      if (!svg) return
      // From the first block's top to the last one's foot: the gaps and margins between them are counted too.
      const all = [...inner.children].map((el) => el.getBoundingClientRect()).filter((r) => r.height > 0)
      const extent = Math.max(...all.map((r) => r.bottom)) - Math.min(...all.map((r) => r.top))
      const next = lineRoom(body.clientHeight, [Math.ceil(extent)], svg.getBoundingClientRect().height)
      setRoom((prev) => (Math.abs(prev - next) < TALL_STEP ? prev : next))
    }
    const ro = new ResizeObserver(read)
    ro.observe(body)
    read()
    return () => ro.disconnect()
  }, [card])
  useEffect(() => {
    if (drill || !refocus.current) return
    const el = refocus.current
    refocus.current = null
    if (el.isConnected && typeof el.focus === 'function') el.focus()
  }, [drill])

  if (!card) return <Waiting kind={asTable ? 'table' : WAITS[waits] || waits} />
  if (!card.payload) return <p className={s.wNote} role="status">{(typeof card.message === 'string' && card.message) || FAILED_SENTENCE}</p>
  // Privacy mode: the member's dollars are out of the words before any view sees them, and a chart of them is blurred.
  const exact = hide ? withoutMoney(card.payload) : card.payload
  const masked = exact !== card.payload
  // A board rounds large amounts to the dollar; the trades behind a figure keep their cents (DrillPanel, below).
  const raw = wholeDollars(exact)
  const view = typeof raw.view === 'string' && Object.hasOwn(VIEWS, raw.view) ? raw.view : 'number'
  // The member's own look for this widget (its settings window), and the rows in their order and count.
  const fine = lookOf(kindOf({ table: asTable, view, look }), opts)
  const aside = setUntaggedAside(raw)
  // "Symbols that cost the most" is a list of losses: a winner has no place at its foot (keepSide.js).
  const sided = keepSide(aside.payload, keep)
  // Rows with too few trades are one line under the rest, and a widget with nothing but those is one sentence (boardPayload.js).
  const few = setThinAside(sided)
  const p = boardNotes(boardFormats(shapeRows(few.payload, fine), title), FIGURES.has(view) && !asTable)
  const nothing = typeof p.empty === 'string' && p.empty && !p.tooLarge ? boardSentence(p.empty) : null
  const empty = nothing || (sided.rows?.length === 0 && aside.payload.rows?.length ? KEPT_NONE[keep] : few.empty)
  // "..., or log a trade." is already the words of the link: the sentence carries it rather than saying it twice.
  const asks = Boolean(nothing && p.sourceKey === 'closed_trades' && nothing.endsWith(ASKS))
  const behind = { ...p, measures: exact.measures, live: true }
  const showBehind = (cell, what, opener) => { seq.current += 1; setDrill({ cell, what, opener, n: seq.current }) }
  const onDrill = drillable && !empty
    ? (cell, what, opener) => {
      if (drill && opener && drill.opener === opener) return
      // A row that is a symbol, or a trade in one, also goes to the board's chart; with no chart to show it on, a trade
      // opens on its own page.
      const charted = symbols && toChart
      if (charted) toChart({ sym: String(what || '').split(' · ')[0] })
      if (charted || !router || !isTradeList(p)) { showBehind(cell, what, opener); return }
      const row = p.rows[Number(opener?.dataset?.builtIndex)]
      tradeOfRow(behind, cell, row).then((href) => {
        if (!live.current) return
        if (href) router.push(href)
        else showBehind(cell, what, opener)
      })
    }
    : null
  const View = VIEWS[viewKey(view, look)]
  const tabled = view === 'table' || asTable
  const skipped = unappliedScope(asked, p.scope)
  // Nothing left after the board's own filters: a wider range or another trade is not what would bring it back.
  const filteredOut = Boolean(nothing && !(Number(p.count) > 0) && asked && p.sourceKey === 'closed_trades' && Object.keys(asked).length > skipped.length)
  return (
    <div className={s.wInner} ref={wrap} data-testid="engine-widget" data-view={view} data-masked={masked ? '' : undefined} data-short={(FIGURES.has(view) && !asTable && short) || undefined}
      data-private-chart={masked && DRAWN.has(view) ? '' : undefined}>
      {empty && hush
        ? <div className={s.wEmpty}><p className={s.wNote}>{NOTHING_YET}</p></div>
        : filteredOut
        ? <div className={s.wEmpty}><p className={s.wNote}>{FILTERED_OUT}</p></div>
        : empty
          ? <div className={s.wEmpty}><p className={s.wNote}>{asks ? nothing.slice(0, -ASKS.length) : empty}{!nothing && few.hint && <>{' '}<HintLink hint={few.hint} /></>}{nothing && p.sourceKey === 'closed_trades' && <>{asks ? '' : ' '}<a className={s.wLink} href={LOG_TRADE_HREF}>{asks ? 'log a trade' : 'Log a trade'}</a>{asks ? '.' : ''}</>}</p></div>
          : asTable && view !== 'table'
            ? <TableAlt params={p} onDrill={onDrill} look={fine} rowName={rowName} board />
            : <View params={p} onDrill={onDrill} width={width} title={title} board look={fine} rowName={view === 'table' ? rowName : undefined} height={SIZED.has(view) && room ? room : undefined} />}
      {!empty && !FIGURES.has(view) && (
        <div className={s.wFoot}>
          {(FADED.has(view) || asTable) && !(view === 'bar' && look && !asTable) && (tabled ? anyUntoldSmall : anySmall)(boardModel(tableModelOf(p), p), p) && <SmallKey />}
          {fine.notes && <CoverageNote params={p} board />}
          {fine.notes && <Footnotes params={p} />}
        </div>
      )}
      {/* A goal widget says its own notice in place of its bar (ProgressView): never twice. */}
      {typeof p.notice === 'string' && p.notice && !(view === 'progress' && progressNoticeOf(p) !== null) && <p className={s.wSmall}>{p.notice}</p>}
      {skipped.length > 0 && <p className={s.wSmall} data-testid="scope-not-applied">{NOT_APPLIED(skipped)}</p>}
      {!empty && few.note && <p className={s.wSmall} data-testid="too-few-note">{few.note}</p>}
      {!empty && aside.note && <p className={s.wSmall} data-testid="untagged-note">{aside.note}</p>}
      {Number(p.truncated) > 0 && <p className={s.wSmall}>{`${p.truncated} more not shown.`}</p>}
      {!empty && fine.notes && FIGURES.has(view) && <Footnotes params={p} />}
      {drill && (
        <DrillPanel key={drill.n} params={behind} cell={drill.cell} what={drill.what} opener={drill.opener}
          onClose={(back) => { refocus.current = back ? drill.opener || null : null; setDrill(null) }} container={wrap} board />
      )}
    </div>
  )
}
