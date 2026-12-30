// The Results strip (results.js): several of the catalogue's numbers side by side in one card, each from its own widget's
// answer. A label over each figure, a hairline between them, as the open book's own strip has. A click or Enter on a
// figure opens the trades behind it, exactly as on the widget it came from.
import { useEffect, useRef, useState } from 'react'
import DrillPanel from '../components/notebook/widgets/builtViews/DrillPanel'
import { SMALL_SAMPLE, cellOf, measuresOf, signedValue, tooFewBare, wholeDollars, withoutMoney } from '../components/notebook/widgets/builtViews/builtModel'
import { boardCount } from '../components/notebook/widgets/builtViews/Counts'
import { useCellGroup } from '../components/notebook/widgets/builtViews/cellGroup'
import usePrivacyOn from '../../../components/a11y/usePrivacyOn'
import EngineWidget from './EngineWidget'
import Waiting from './Waiting'
import { boardFormats } from './boardPayload'
import { emptyOf } from './widgetRegistry'
import { figuresOf } from './results'
import { FAILED_SENTENCE } from './boardWords'
import { lookOf } from './widgetLook'
import s from './Board.module.css'

// A drawdown's dates under the figure: the server's own sentence up to its first stop, when that is short enough to stand there.
const UNDER_MAX = 26
const datesOf = (p) => {
  const line = typeof p?.drawdown?.line === 'string' ? p.drawdown.line : ''
  const short = line.split(';')[0].replace(/^From /, '').replace(/\.$/, '')
  return short && short.length <= UNDER_MAX ? short : ''
}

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
    tone: none ? null : signedValue(c), count, dates: figure.id === 'max_drawdown' ? datesOf(p) : '',
    said: [count, c.small ? SMALL_SAMPLE : '', more].filter(Boolean).join(', '),
    params: { ...p, measures: exact.measures, live: true }, empty: emptyOf(card),
  }
}

export default function ResultsStrip({ widget, card, asked = null, hush = false, drillable = true, failure = null }) {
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
  const figures = figuresOf(widget)
  const cards = card?.strip || {}
  const answered = f => cards[f.type] || (failure ? { message: failure } : null)
  if (figures.some(f => !answered(f))) return <Waiting kind="strip" n={figures.length} />
  // Nothing behind any of them, or not one of them arrived: one sentence, said as the first figure's own widget says it.
  if (emptyOf(card) || figures.every(f => !answered(f).payload)) return <EngineWidget card={answered(figures[0])} asked={asked} hush={hush} drillable={false} />
  const look = lookOf('number', widget.opts)
  const got = figures.map(f => read(f, answered(f), hide))
  // The first figure says what they were all made from; another says it only when its own count is not the same.
  const base = got.find(g => g.count)?.count
  const under = (g, i) => {
    if (!look.counts || !g.count) return g.dates || ''
    const own = i === got.findIndex(x => x.count) || g.count !== base ? g.count : ''
    return [own || g.dates, g.small ? SMALL_SAMPLE : ''].filter(Boolean).join(', ')
  }
  const longest = Math.max(4, ...got.map(g => (g.none ? 0 : g.text.length)))
  const open = drill && got.find(g => g.id === drill.id && g.params)
  return (
    <div className={s.stripBox} ref={wrap} data-testid="results-strip">
      <div className={s.strip} data-odd={got.length % 2 ? '' : undefined} data-align={look.align === 'center' ? 'center' : undefined} data-fig={look.fig !== 'auto' ? look.fig : undefined}
        style={{ '--n': Math.min(got.length, 8), '--long': longest }} {...group.groupProps}>
        {got.map((g, i) => {
          const go = drillable && g.params && !g.empty ? (el) => {
            if (drill?.opener !== el) setDrill({ id: g.id, opener: el, n: (drill?.n || 0) + 1 })
          } : null
          return (
            <div key={g.id} className={s.fig} data-figure={g.id} data-drill={go ? '' : undefined} title={g.said || undefined}
              {...group.itemProps(i, go, `${g.label}: ${g.text}${g.said ? `, ${g.said}` : ''}`)}>
              <span className={s.figName}>{g.label}</span>
              <span className={s.figValue} data-none={g.none ? '' : undefined} data-tone={g.tone > 0 ? 'up' : g.tone < 0 ? 'down' : undefined}>{g.text}</span>
              <span className={s.figUnder}>{under(g, i) || '\u00a0'}</span>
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
