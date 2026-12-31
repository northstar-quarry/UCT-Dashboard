// app/src/components/chart/builder/inspect/WhyProgramPanel.jsx
//
// ⭐⭐ (2026-12-30) "WHY DID IT FIRE?" FOR A PROGRAM: the panel a formula has had (`WhyFiredPanel.jsx`). The newest bars a
// marker, a shading, a candle colour or an alert came true on, the newest bar ("why not now" is one tap) and any bar by
// its date; picking one shows every condition behind it with what it read there (`whyInside.js`).
// ⛔ The first line is the chart's own answer. The conditions under it are read from the program; where they do not add up
// to that answer, it says so.
import { useEffect, useRef, useState } from 'react'
import { askableIn, recentFires, whyInside } from './whyInside'
import { barWhen, isIntraday } from './barTime'

const RECENT = 8
const MARK = { yes: 'yes', no: 'no', open: 'not looked at' }

export default function WhyProgramPanel({ source, look, tf = 'D' }) {
  const [seen, setSeen] = useState(null)          // {of, look, asks} once the program has been run
  const [key, setKey] = useState(null)
  const [picked, setPicked] = useState(null)
  const [why, setWhy] = useState(null)
  const [dateText, setDateText] = useState('')
  const [dateMiss, setDateMiss] = useState(false)
  const asked = useRef(0)

  useEffect(() => {
    let live = true
    Promise.resolve().then(() => look(source))
      .then(async (r) => ({ look: r, asks: r && r.ok ? await askableIn(source, r) : [] }))
      .catch(() => ({ look: { ok: false, bars: [] }, asks: [] }))
      .then((r) => { if (live) { setSeen({ of: source, ...r }); setPicked(null); setWhy(null) } })
    return () => { live = false }
  }, [source, look])

  const asks = seen ? seen.asks : []
  const now = asks.find((a) => a.key === key) || asks[0] || null
  if (!seen || seen.of !== source) return <p role="status">Running it on this chart…</p>
  if (!seen.look.ok) return <p data-testid="why-program-stopped">It does not run on this chart, so there is nothing to explain.</p>
  if (!now) return <p data-testid="why-program-none">This indicator draws values, not signals: nothing in it fires. Look inside a bar, in the Code tab, shows every value on a bar.</p>

  const fired = recentFires(seen.look, now.key, RECENT)
  const bars = seen.look.bars
  const newest = bars.length - 1
  const dateOf = (i) => barWhen(bars[i], isIntraday(tf)) || `bar ${i + 1}`
  const ask = (k, i) => {
    const id = asked.current + 1
    asked.current = id
    setPicked(i)
    setWhy(null)
    whyInside(look, seen.look, source, k, i).then((w) => { if (asked.current === id) setWhy(w) })
  }
  const findByDate = () => {
    const want = dateText.trim()
    if (!want) return
    let at = -1
    for (let i = newest; i >= 0; i--) if (String(bars[i].t || '').slice(0, 16).replace('T', ' ').startsWith(want) || dateOf(i).startsWith(want)) { at = i; break }
    setDateMiss(at < 0)
    if (at >= 0) ask(now.key, at)
  }
  return (
    <div data-testid="why-program">
      {asks.length > 1 && (
        <div role="group" aria-label="What to explain">
          {asks.map((a) => (
            <button key={a.key} type="button" data-testid="why-program-ask" aria-pressed={a.key === now.key}
              onClick={() => { asked.current += 1; setKey(a.key); setPicked(null); setWhy(null) }}>{a.title}</button>
          ))}
        </div>
      )}
      <p>{fired.length ? `Pick a bar “${now.title}” was on, or the newest bar:` : `“${now.title}” has not been on this chart. The newest bar:`}</p>
      <div role="group" aria-label="Bars">
        {fired.map((i) => (
          <button key={i} type="button" data-testid="why-program-bar" aria-pressed={picked === i} onClick={() => ask(now.key, i)}>{dateOf(i)}</button>
        ))}
        {fired[0] !== newest && (
          <button type="button" data-testid="why-program-newest" aria-pressed={picked === newest} onClick={() => ask(now.key, newest)}>
            Newest bar ({dateOf(newest)})
          </button>
        )}
      </div>
      <div role="group" aria-label="Pick a bar by its date">
        <input type="text" value={dateText} placeholder="A bar by date, e.g. 2026-03-05" aria-label="Bar date" data-testid="why-program-date"
          onChange={(e) => { setDateText(e.target.value); setDateMiss(false) }} onKeyDown={(e) => { if (e.key === 'Enter') findByDate() }} />
        <button type="button" data-testid="why-program-date-go" onClick={findByDate}>Show</button>
        {dateMiss && <span data-testid="why-program-date-miss"> This chart does not hold a bar on {dateText.trim()}.</span>}
      </div>
      {picked !== null && !why && <p role="status">Reading {dateOf(picked)}…</p>}
      {picked !== null && why && !why.ok && <p data-testid="why-program-cannot">This program is written in a way that cannot be explained one condition at a time. Look inside a bar, in the Code tab, shows its values there.</p>}
      {picked !== null && why && why.ok && (
        <div aria-live="polite">
          <p data-testid="why-program-answer">{dateOf(picked)}: “{now.title}” was {why.held ? 'on' : 'not on'}.{why.lines.length ? '' : ' Nothing in the program decides it bar by bar.'}</p>
          <ul data-testid="why-program-lines">
            {why.lines.map((l, k) => (
              <li key={k} data-held={l.held === null ? 'open' : l.held ? 'yes' : 'no'} style={{ marginLeft: `${l.depth * 14}px` }}>
                {MARK[l.held === null ? 'open' : l.held ? 'yes' : 'no']}: {l.text}
              </li>
            ))}
          </ul>
          {!why.agrees && <p data-testid="why-program-differs">These conditions do not add up to what the chart shows on this bar: the program decides it in a way this list does not follow. The chart’s answer is the one above.</p>}
          {why.cut && <p>The program reads more on this bar than is listed here.</p>}
        </div>
      )}
    </div>
  )
}
