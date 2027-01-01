/**
 * What the Insights sections are made of, so that they read as one page: a part with its name and its choices, a line of
 * figures, rows that compare (setups, symbols, moods, verdicts) with a bar for the result, the words for a sample too
 * small to judge, and a "?" that holds the explanation.
 */
import { Children, Fragment, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import usePrivacyOn from '../../../../components/a11y/usePrivacyOn'
import UIcon from '../../../../components/ui/UIcon'
import { WORDING } from '../../lib/sampleSize'
import { watchSize } from '../../lib/watchers'
import { inside, sentence, tooFew, toneOf } from './partWords'
import s from './parts.module.css'

const TOO_FEW = sentence(WORDING.too_few)

/** A part of a section: its name, a "?" (`help`), a few quiet words (`hint`), its choices at the right, what it shows. */
export function Part({ title, help, hint, right, children, ...rest }) {
  return (
    <section className={s.part} {...rest}>
      {(title || right) && (
        <div className={s.head}>
          {title && <h3 className={s.name}>{title}</h3>}
          {help && <Help about={title}>{help}</Help>}
          {hint && <span className={s.hint}>{hint}</span>}
          {right && <div className={s.right}>{right}</div>}
        </div>
      )}
      {children}
    </section>
  )
}

// Where a few figures fall onto a second row, the rows are halved: seven stand as four and three, nine as five and four.
function evenRows(dl) {
  if (!dl) return
  dl.style.maxWidth = ''
  const at = [...dl.children].map((f) => f.getBoundingClientRect())
  const n = at.length
  const half = Math.ceil(n / 2)
  const first = at.filter((r) => r.top <= at[0].top).length
  if (n < 4 || first <= half || first === n || at[n - 1].top > at[first].top) return   // even already, one row, or three
  const css = getComputedStyle(dl)
  if (css.display !== 'flex') return
  const above = at[half - 1].right - at[0].left
  const under = at[first - 1].right - at[half].left + (parseFloat(css.columnGap) || 0) + at[n - 1].right - at[first].left
  const wide = Math.max(above, under)
  if (wide < at[half].right - at[0].left) dl.style.maxWidth = `${Math.ceil(wide) + 1}px`
}

/** Figures side by side; each is a `<Figure>`. On a phone they stand in even columns, the main one over two: three where every
 *  name and value is short enough and the rows fill up, else two. */
export function Figures({ children }) {
  const box = useRef(null)
  useLayoutEffect(() => { evenRows(box.current) })
  useEffect(() => watchSize(box.current.parentElement, () => evenRows(box.current)), [])
  const all = Children.toArray(children).map((f) => f.props || {})
  const lead = all.some((f) => f.lead) ? 1 : 0
  const short = all.every((f) => f.lead || (`${f.label}`.length <= 16 && `${f.value}`.length <= 12))
  const three = short && ((all.length + lead) % 3 !== 1 || (all.length - lead) % 2 === 1)
  return <dl ref={box} className={s.figures} data-cols={three ? 3 : 2} data-five={(lead && all.length === 5) || undefined}>{children}</dl>
}

/** One figure. `sign`: the number whose sign colours the value. `money` hides it in privacy mode, `lead` makes it the main
 *  one, `few` says it stands on too few trades to have a colour, `note` is a quiet word under it. */
export function Figure({ label, value, sign, money = false, lead = false, few = false, note = null, ...rest }) {
  return (
    <div className={s.figure} data-main={lead || undefined} {...rest}>
      <dt>{label}</dt>
      <dd data-tone={few ? undefined : toneOf(sign)} data-lead={lead || undefined} data-few={few || undefined} data-private={money || undefined}>{value}</dd>
      {note && <dd className={s.figureNote}>{note}</dd>}
    </div>
  )
}

// One result as a bar from the zero line. Not drawn in privacy mode: its colour and length are the result.
function Bar({ value, low, high }) {
  const hidden = usePrivacyOn()
  const span = high - low
  if (hidden || !span) return <span className={s.bar} data-none="" aria-hidden="true" />
  const zero = (-low / span) * 100
  const size = Math.max(0.5, (Math.abs(value || 0) / span) * 100)
  return (
    <span className={s.bar} style={{ '--zero': `${zero}%` }} aria-hidden="true">
      {!!value && <i data-sign={value < 0 ? 'down' : 'up'} style={{ left: `${value < 0 ? zero - size : zero}%`, width: `${size}%` }} />}
    </span>
  )
}

// Too narrow for this many columns? Then a row is its name and its result, with the rest in small words under them; on a
// phone without the columns marked `extra`.
const PHONE = 480
function useNarrow(box, columns) {
  const [narrow, setNarrow] = useState(null)
  const need = 120 + columns.slice(1).reduce((sum, c) => sum + (c.bar ? 190 : 76), 0)
  useEffect(() => {
    if (!box.current) return undefined
    const table = box.current.firstElementChild
    let least = need
    return watchSize([box.current, table], () => {
      const w = box.current?.clientWidth
      if (!w) return
      // Its words can need more room than the number of columns says.
      if (!table.dataset.narrow && table.offsetWidth > w + 1) least = table.offsetWidth
      setNarrow(w >= least ? null : w < PHONE ? 'phone' : 'card')
    })
  }, [box, need])
  return narrow
}

const SHORT = 26   // a name up to this long stays on one line where the columns stand side by side

/**
 * Rows that compare. `columns`: `{ key, label, cell(row), main?, bar?(row), sign?(row), money?, extra?, blank?, text?, said?, title? }`. The
 * first column is the row's name; `main` is its result (it stays beside the name on a narrow card); `bar` gives the number its bar
 * shows, on the scale of all rows, or of `scale` where two lists must compare; `extra` is left out on a phone, where the row
 * has another way to it; `blank` keeps the column's name for a screen reader; `text`: words, which begin at the left; `said`: a main
 * figure that is no total (an average) keeps its name before it on a narrow card, where no heading says it; `title` explains a heading.
 * `noteOf(row)`: quiet words under the name; `lineOf(row)`: a longer remark, on a line of its own under the row.
 * `countOf(row)`: how many trades the row stands on (`Infinity` where there is nothing to judge); its figures (not its result, which is a
 * fact) go quiet where they are too few, which is said under its name, or once under the table where it is so for every row.
 * `titled`: the first heading stays on a narrow card, as a small line over the rows, where nothing else says what they are.
 */
export function StatTable({ label, columns, rows, keyOf, noteOf, lineOf, countOf, scale = null, titled = false }) {
  const box = useRef(null)
  const narrow = useNarrow(box, columns)
  const barOf = columns.find((c) => c.bar)?.bar
  const [low, high] = useMemo(() => {
    const all = scale || (barOf ? rows.map(barOf).filter(Number.isFinite) : [])
    return [Math.min(0, ...all), Math.max(0, ...all)]
  }, [rows, barOf, scale])
  const counts = countOf ? rows.map(countOf).filter(Number.isFinite) : []
  const allFew = counts.length > 0 && counts.every(tooFew)
  return (
    <div ref={box} className={s.tableBox}>
      <table className={s.table} aria-label={label} data-narrow={narrow || undefined} data-many={columns.length > 5 || undefined} data-said={columns.some((c) => c.said) || undefined} data-titled={titled || undefined}>
        <thead>
          <tr>{columns.map((c) => <th key={c.key} scope="col" title={c.title} data-text={c.text || undefined}>{c.blank ? <span className="sr-only">{c.label}</span> : c.label}</th>)}</tr>
        </thead>
        <tbody>
          {rows.map((r) => {
            const few = countOf ? tooFew(countOf(r)) : false
            const note = noteOf?.(r)
            const line = lineOf?.(r)
            return (
              <Fragment key={keyOf(r)}>
                <tr data-row={keyOf(r)} data-few={few || undefined}>
                  {columns.map((c, i) => {
                    if (i === 0) {
                      const name = c.cell(r)
                      return (
                        <th key={c.key} scope="row" className={s.rowName} data-short={(typeof name === 'string' && name.length <= SHORT) || undefined}>
                          {name}
                          {note && <span className={s.rowNote}>{note}</span>}
                          {few && !allFew && <span className={s.rowNote}>{TOO_FEW}</span>}
                        </th>
                      )
                    }
                    const said = c.cell(r)
                    const value = <span className={s.value} data-tone={toneOf(c.sign?.(r))} data-private={c.money || undefined}>{said}</span>
                    return (
                      <td key={c.key} data-unknown={(!c.main && said === '—') || undefined} data-label={c.blank ? undefined : c.label} data-text={c.text || undefined} data-main={c.main || undefined} data-said={c.said || undefined} data-bar={c.bar ? '' : undefined} data-extra={c.extra || undefined}>
                        {c.bar ? <span className={s.barCell}><Bar value={c.bar(r)} low={low} high={high} />{value}</span> : value}
                      </td>
                    )
                  })}
                </tr>
                {line && <tr data-line=""><td colSpan={columns.length}>{line}</td></tr>}
              </Fragment>
            )
          })}
        </tbody>
      </table>
      {allFew && <p className={s.foot}>{counts.length > 1 ? 'Too few trades in each to judge yet.' : 'Too few trades to judge yet.'}</p>}
    </div>
  )
}

/** A row's number of trades, as the door to them in the journal, or plain where there is none (`onClick`: useTradesDoor.js). `of`: whose they
 *  are, "View 8 NVDA trades in the journal". */
export function TradesButton({ n, of, onClick }) {
  if (!onClick) return n
  return (
    <button type="button" className={s.trades} aria-label={`View ${n} ${of} ${n === 1 ? 'trade' : 'trades'} in the journal`} onClick={onClick}>
      {n}<UIcon name="chevronRight" size={11} gold={false} />
    </button>
  )
}

/** "too few to judge", where a figure stands on fewer than ten trades. */
export function Few({ n }) {
  return tooFew(n) ? <span className={s.few}>{WORDING.too_few}</span> : null
}

/** One quiet line where there is nothing to show, with what to do about it. */
export function Nothing({ children, action = null, ...rest }) {
  return <div className={s.nothing} {...rest}><span>{children}</span>{action}</div>
}

/** A "?" beside a name: what the part shows, when it is asked for. */
export function Help({ about, children }) {
  const [at, setAt] = useState(null)
  const btn = useRef(null)
  const box = useRef(null)
  const id = useId()
  useEffect(() => {
    if (!at) return undefined
    const away = (e) => { if (!box.current?.contains(e.target) && !btn.current?.contains(e.target)) setAt(null) }
    const gone = () => setAt(null)
    const doc = btn.current.ownerDocument, win = doc.defaultView      // the window the button is in: a widget can have its own
    doc.addEventListener('pointerdown', away, true)
    win.addEventListener('scroll', gone, true)
    return () => {
      doc.removeEventListener('pointerdown', away, true)
      win.removeEventListener('scroll', gone, true)
    }
  }, [at])
  // The keys stay with the button (Safari does not give it them on a press): Escape there closes this, not the window under it.
  const onKey = (e) => { if (at && e.key === 'Escape') { e.stopPropagation(); setAt(null) } }
  const toggle = () => {
    btn.current.focus()
    if (at) { setAt(null); return }
    const r = btn.current.getBoundingClientRect(), wide = btn.current.ownerDocument.defaultView.innerWidth
    const room = Math.min(320, wide - 24)
    setAt({ on: btn.current.ownerDocument.body, left: Math.max(12, Math.min(r.left - 8, wide - room - 12)), top: r.bottom + 6 })
  }
  return (
    <>
      <button ref={btn} type="button" className={s.help} aria-label={`About ${inside(about)}`} aria-expanded={!!at} aria-controls={at ? id : undefined} onClick={toggle} onKeyDown={onKey}>?</button>
      {at && createPortal(<div ref={box} id={id} role="note" className={s.helpBox} style={{ left: at.left, top: at.top }}>{typeof children === 'string' ? <p>{children}</p> : children}</div>, at.on)}
    </>
  )
}
