// The Results strip (results.js): several of the catalogue's numbers side by side in one card, each from its own widget's
// answer. A label over each figure, a hairline between them, as the open book's own strip has. A click or Enter on a
// figure opens the trades behind it, exactly as on the widget it came from.
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import DrillPanel from '../components/notebook/widgets/builtViews/DrillPanel'
import { SMALL_SAMPLE, cellOf, measuresOf, signedValue, tooFewBare, wholeDollars, withoutMoney } from '../components/notebook/widgets/builtViews/builtModel'
import { boardCount } from '../components/notebook/widgets/builtViews/Counts'
import { useCellGroup } from '../components/notebook/widgets/builtViews/cellGroup'
import usePrivacyOn from '../../../components/a11y/usePrivacyOn'
import { watchSize } from '../lib/watchers'
import EngineWidget from './EngineWidget'
import Waiting from './Waiting'
import { boardFormats } from './boardPayload'
import { emptyOf } from './widgetRegistry'
import { figuresOf, stripFit } from './results'
import { FAILED_SENTENCE } from './boardWords'
import { lookOf } from './widgetLook'
import s from './Board.module.css'

// A drawdown's dates under the figure: the server's own sentence up to its first stop, when that is short enough to stand there.
// The server says the year of every day that is not in this one. Of the last twelve months "Aug 17" can only be one day, so the year
// is left out here, as on the charts beside it: on 2027-01-01 the two years made the line too long, and no dates stood there at all.
// The whole sentence, with its years, is on the figure.
const UNDER_MAX = 26
const lately = (day, asOf) => typeof day === 'string' && typeof asOf === 'string' && day.slice(0, 10) > `${Number(asOf.slice(0, 4)) - 1}${asOf.slice(4, 10)}`
const datesOf = (p) => {
  const d = p?.drawdown
  const line = typeof d?.line === 'string' ? d.line : ''
  const said = line.split(';')[0].replace(/^From /, '').replace(/\.$/, '')
  const short = lately(d?.peak || d?.trough, p?.asOf) ? said.replace(/, \d{4}(?= to |$)/g, '') : said
  return short && short.length <= UNDER_MAX ? short : ''
}

/** How wide words are on one line, whatever room they have. */
const widthOf = (el) => { const r = el.ownerDocument.createRange(); r.selectNodeContents(el); return Math.ceil(r.getBoundingClientRect?.().width || 0) }

/** One figure, worked out: what it says, what it was made from, and the answer it came from. */
function read(figure, card, hide) {
  if (!card?.payload) return { ...figure, text: '—', said: (typeof card?.message === 'string' && card.message) || FAILED_SENTENCE, tone: null }
  const exact = hide ? withoutMoney(card.payload) : card.payload
  const p = boardFormats(wholeDollars(exact))
  const measures = measuresOf(p)
  const k = measures.findIndex(m => m.key === figure.id)
  if (k < 0) return { ...figure, text: '—', said: '', tone: null }
  const c = tooFewBare(cellOf(p.value, k + 1, measures[k]))
  const none = typeof c.value !== 'number'
  const count = boardCount(p, k + 1, measures[k]).text
  const more = figure.id === 'max_drawdown' ? p.drawdown?.line : ''
  return {
    ...figure, label: measures[k].label || figure.label, text: none && !c.hidden && !c.full ? '—' : c.text, none, small: c.small,
    tone: none ? null : signedValue(c), count, short: count.split(', ')[0], dates: figure.id === 'max_drawdown' ? datesOf(p) : '',
    said: [count, c.small ? SMALL_SAMPLE : '', more, typeof p.notice === 'string' ? p.notice : ''].filter(Boolean).join(', '),
    params: { ...p, measures: exact.measures, live: true }, empty: emptyOf(card),
  }
}

export default function ResultsStrip({ widget, card, asked = null, hush = false, drillable = true, failure = null, grows = false }) {
  const hide = usePrivacyOn()
  const group = useCellGroup()
  const wrap = useRef(null)
  const refocus = useRef(null)
  const [drill, setDrill] = useState(null)       // { id, opener, n }
  useEffect(() => {
    if (drill || !refocus.current) return
    const el = refocus.current
    refocus.current = null
    if (el.isConnected) el.focus?.()
  }, [drill])
  const [fit, setFit] = useState(null)           // { cols, brief }: how it stands in the room it has (results.js)
  // Before the first paint, and in the same frame as any change of the card's size. `grows`: a card as tall as what it says
  // (a phone's) is never too short.
  useLayoutEffect(() => {
    const box = wrap.current
    const body = box?.parentElement
    if (!body) return undefined
    const read = () => {
      const strip = box.firstElementChild
      if (!strip || !box.clientWidth) return
      const next = stripFit({
        width: box.clientWidth, height: grows ? 0 : body.clientHeight,
        big: parseFloat(strip.ownerDocument.defaultView.getComputedStyle(strip).getPropertyValue('--full')), long: Number(strip.style.getPropertyValue('--long')),
        figs: [...strip.children].map(f => [...f.querySelectorAll('[data-words]')].map(widthOf)),
      })
      setFit(prev => (prev && prev.cols === next.cols && prev.brief === next.brief ? prev : next))
    }
    read()
    return watchSize(body, () => flushSync(read))
  }, [card, widget, hide, grows])
  const figures = figuresOf(widget)
  const cards = card?.strip || {}
  const answered = f => cards[f.type] || (failure ? { message: failure } : null)
  if (figures.some(f => !answered(f))) return <Waiting kind="strip" n={figures.length} />
  // Nothing behind any of them, or not one of them arrived: one sentence, said as the first figure's own widget says it.
  if (emptyOf(card) || figures.every(f => !answered(f).payload)) return <EngineWidget card={answered(figures[0])} asked={asked} hush={hush} drillable={false} />
  const look = lookOf('number', widget.opts)
  const got = figures.map(f => read(f, answered(f), hide))
  // The first figure says what they were all made from; another says it only when its own count is not the same. Few trades
  // behind all of them is said once, beside that count. Why a count is short ("9 have no stop") is told on the figure.
  const first = got.findIndex(g => g.count)
  const base = got[first]?.count
  const allFew = got.some(g => g.small && g.count === base)
  const under = (g, i) => {
    if (!look.counts || !g.count) return [g.dates].filter(Boolean)
    const own = i === first || g.count !== base ? g.short : ''
    return [own || g.dates, (i === first ? allFew : g.small && !allFew) ? SMALL_SAMPLE : ''].filter(Boolean)
  }
  const longest = Math.max(4, ...got.map(g => (g.none ? 0 : g.text.length)))
  const open = drill && got.find(g => g.id === drill.id && g.params)
  return (
    <div className={s.stripBox} ref={wrap} data-testid="results-strip">
      <div className={s.strip} data-odd={got.length % 2 ? '' : undefined} data-two={fit?.cols === 2 ? '' : undefined} data-brief={fit?.brief ? '' : undefined} data-align={look.align === 'center' ? 'center' : undefined} data-fig={look.fig !== 'auto' ? look.fig : undefined}
        style={{ '--n': Math.min(got.length, 8), '--long': longest, ...(fit ? { '--cols': fit.cols } : {}) }} {...group.groupProps}>
        {got.map((g, i) => {
          const go = drillable && g.params && !g.empty ? (el) => {
            if (drill?.opener !== el) setDrill({ id: g.id, opener: el, n: (drill?.n || 0) + 1 })
          } : null
          const words = under(g, i)
          return (
            <div key={g.id} className={s.fig} data-figure={g.id} data-drill={go ? '' : undefined} title={g.said || undefined}
              {...group.itemProps(i, go, `${g.label}: ${g.text}${g.said ? `, ${g.said}` : ''}`)}>
              <span className={s.figName} data-words="">{g.label}</span>
              <span className={s.figValue} data-none={g.none ? '' : undefined} data-tone={g.tone > 0 ? 'up' : g.tone < 0 ? 'down' : undefined}>{g.text}</span>
              <span className={s.figUnder}>{words.length ? words.flatMap((t, k) => [k ? ' ' : null, <span key={t} data-words="">{k < words.length - 1 ? `${t},` : t}</span>]) : '\u00a0'}</span>
            </div>
          )
        })}
      </div>
      {open && (
        <DrillPanel key={drill.n} params={open.params} cell={{}} what={open.label} opener={drill.opener} container={wrap} board
          onClose={(back) => { refocus.current = back ? drill.opener || null : null; setDrill(null) }} />
      )}
    </div>
  )
}
