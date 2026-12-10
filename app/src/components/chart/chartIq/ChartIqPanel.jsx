// app/src/components/chart/chartIq/ChartIqPanel.jsx — Chart IQ's one-line read and its six switches.
//
// Collapsed (the default) it is one strip under the OHLC legend: `◆ Chart IQ  <read line>  ⚙  ×`. The read line is the
// engine's own (C12: trend state · pattern or cycle phase · nearest level, at most 90 characters). Clicking the strip opens
// the switches: a 240 px popover on desktop, a bottom sheet at the touch tier (≤ 1024 px). The popover holds the six
// switches (their glyphs drawn in each area's colour double as the legend), "What the marks mean", the small
// "Was this read right? Yes · Partly · No" row, and one line "Education only, not advice." Nothing else: the style picker,
// trade plan, lenses, thesis, card table, watches, base checklist, engine switch and market lines are gone (BUILD-PLAN §4).
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { mutate } from 'swr'
import { AREAS, STYLE, SENS_LEVELS, conceptKinds, levelOf, offKinds, saveAreas, readLine, visibleIds } from './chartIqPlan'
import { chartIqKey, getChartIqEngine } from '../../../hooks/useChartIq'
import ChartIqContextStrip, { contextItems } from './ChartIqContextStrip'
import ChartIqFactsRow, { factItems } from './ChartIqFactsRow'
import ChartIqTonight from './ChartIqTonight'
import { ChartIqViewToggle } from './ChartIqPlanCard'
import { registerShortcuts } from '../../../pages/command/shortcutRegistry'
import { modalLayerOpen } from '../../../lib/topLayer'

// The endpoint keeps its votes (api/services/chart_iq/feedback.py VOTES); the words a member sees are Yes / Partly / No.
export const VOTES = [['useful', 'Yes'], ['partly', 'Partly'], ['noise', 'No']]

const gold = 'var(--gold, #e3b341)'
const sub = { color: 'var(--text-muted, #8b949e)', fontSize: 11 }
const srOnly = { position: 'absolute', width: 1, height: 1, padding: 0, margin: -1, overflow: 'hidden', clip: 'rect(0,0,0,0)', whiteSpace: 'nowrap', border: 0 }

function useTouchTier() {
  const q = '(max-width: 1024px)'
  const read = () => { try { return !!(window.matchMedia && window.matchMedia(q).matches) } catch { return false } }
  const [on, setOn] = useState(read)
  useEffect(() => {
    let mq
    try { mq = window.matchMedia && window.matchMedia(q) } catch { mq = null }
    if (!mq || !mq.addEventListener) return undefined
    const f = () => setOn(mq.matches)
    mq.addEventListener('change', f)
    return () => mq.removeEventListener('change', f)
  }, [])
  return on
}

// One vote and a note per member, per chart, per day (POST /api/chart-iq/{sym}/feedback). The note appears only for
// Partly / No. `markIds` are the marks on screen, so a "No" can name what was wrong.
export function ChartIqFeedback({ data, markIds = [] }) {
  const [vote, setVote] = useState(data?.my_feedback?.vote || '')
  const [note, setNote] = useState(data?.my_feedback?.note || '')
  const [state, setState] = useState('')
  useEffect(() => {
    setVote(data?.my_feedback?.vote || ''); setNote(data?.my_feedback?.note || ''); setState('')
  }, [data?.ticker, data?.asof]) // eslint-disable-line react-hooks/exhaustive-deps
  const save = async (v) => {
    const pick = v || vote
    if (!pick) { setState('Pick Yes, Partly or No first'); return }
    setVote(pick); setState('Saving...')
    try {
      const r = await fetch(`/api/chart-iq/${encodeURIComponent(data.ticker)}/feedback`, {
        method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ asof: data.asof, vote: pick, note: pick === 'useful' ? '' : note, version: data.version || '', mark_ids: markIds }),
      })
      if (!r.ok) throw new Error(r.status === 429 ? 'Daily limit reached' : `HTTP ${r.status}`)
      const saved = await r.json()
      mutate(chartIqKey(data.ticker, 'D', true, getChartIqEngine()), (d) => (d ? { ...d, my_feedback: saved } : d), { revalidate: false })
      setState('Saved, thank you')
    } catch (e) {
      setState(`Not saved: ${e.message}`)
    }
  }
  const link = (on) => ({
    background: 'none', border: 0, padding: '2px 2px', minHeight: 24, cursor: 'pointer', fontSize: 11, fontWeight: on ? 700 : 400,
    color: on ? gold : 'inherit', textDecoration: on ? 'underline' : 'none',
  })
  return (
    <div data-testid="chart-iq-feedback" style={{ fontSize: 11 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexWrap: 'wrap' }}>
        <span style={sub}>Was this read right?</span>
        {VOTES.map(([id, label], k) => (
          <span key={id} style={{ display: 'inline-flex', alignItems: 'center' }}>
            {k ? <span aria-hidden="true" style={sub}>·</span> : null}
            <button type="button" aria-pressed={vote === id} style={link(vote === id)} onClick={() => save(id)}>{label}</button>
          </span>
        ))}
      </div>
      {vote && vote !== 'useful' ? (
        <>
          <textarea value={note} onChange={(e) => setNote(e.target.value)} rows={2} maxLength={2000} aria-label="What did Chart IQ get wrong or miss?"
            placeholder="What was wrong or missing?"
            style={{ width: '100%', boxSizing: 'border-box', marginTop: 4, resize: 'vertical', fontSize: 12, padding: 4, borderRadius: 4,
              background: 'var(--bg, #0d1117)', color: 'inherit', border: '1px solid var(--border, #2a2f36)' }} />
          <button type="button" onClick={() => save('')}
            style={{ ...link(false), border: '1px solid var(--border, #2a2f36)', borderRadius: 4, padding: '1px 8px', marginTop: 2 }}>Save note</button>
        </>
      ) : null}
      <div style={sub} role="status">{state}</div>
    </div>
  )
}

/** Why a read failed, in plain words. Only the engine's own data reasons are shown as-is; anything else stays generic. */
export function errorText(error) {
  if (!error) return ''
  const d = String(error.detail || '')
  if (error.status === 503) return 'still reading this chart...'   // the hook retries a 503 by itself
  if (/not enough daily bars|needs ~?6 weeks/i.test(d)) return 'needs ~6 weeks of daily history'
  const since = d.match(/no daily bars since (\d{4}-\d{2}-\d{2})/i)
  if (since) return `no recent trading for this symbol (last bar ${since[1]})`
  if (/no daily bars|no bars/i.test(d)) return 'has no daily bars for this symbol'
  return 'could not read this chart'
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/** "2026-10-30" -> "Oct 30 close". Pure string work: no Date, no time zone. */
export function closeLabel(asof) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(asof || '')
  if (!m) return ''
  return `${MONTHS[Number(m[2]) - 1] || m[2]} ${Number(m[3])} close`
}

/** True during the regular session (Mon-Fri 9:30-16:00 New York): the strip then says the read is from a close. */
export function marketHours(now = new Date()) {
  try {
    const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', weekday: 'short', hour: '2-digit',
      minute: '2-digit', hourCycle: 'h23' }).formatToParts(now).map((x) => [x.type, x.value]))
    if (p.weekday === 'Sat' || p.weekday === 'Sun') return false
    const m = Number(p.hour) * 60 + Number(p.minute)
    return m >= 570 && m < 960
  } catch { return false }
}

/** One switch's glyph, drawn in its area's colour and line style: the switch list is also the legend. */
export function AreaGlyph({ id }) {
  const g = {
    sr: <><line x1="1" y1="3" x2="21" y2="3" stroke={STYLE.sr.resistance} strokeWidth="1.5" /><line x1="1" y1="9" x2="21" y2="9" stroke={STYLE.sr.support} strokeWidth="1.5" /></>,
    trend: <><line x1="1" y1="10" x2="21" y2="1" stroke={STYLE.trend.color} strokeWidth="1.5" /></>,
    pattern: <><rect x="3" y="2" width="12" height="8" fill="none" stroke={STYLE.pattern.color} strokeWidth="1.25" /><line x1="15" y1="2" x2="21" y2="2" stroke={STYLE.pattern.pivot} strokeWidth="1.25" strokeDasharray="2 1.5" /></>,
    candle: <><path d="M 6 4 L 3 10 L 9 10 Z" fill={STYLE.candle_mark.bull} /><path d="M 16 8 L 13 2 L 19 2 Z" fill={STYLE.candle_mark.bear} /></>,
    cycle: <><path d="M 1 9 C 6 9 8 3 12 3 S 18 6 21 5" fill="none" stroke={STYLE.ma.ema10.color} strokeWidth="1" /><path d="M 11 11 L 11 7 M 9 8.5 L 11 6.5 L 13 8.5" stroke={STYLE.cycle.bull} fill="none" strokeWidth="1" /></>,
    gap: <><rect x="1" y="3" width="20" height="6" fill={STYLE.gap.untagged.fill} fillOpacity="0.35" /></>,
    // r19 B3: a pink anchored VWAP curve over a long-dashed weekly level
    // r19 B7: an amber diamond (a named setup / signal at its bar)
    concepts: <><path d="M 11 2 L 16 7 L 11 12 L 6 7 Z" fill={STYLE.concepts.bull} /></>,
    ref: <><path d="M 1 10 C 6 9 9 4 13 4 S 19 3 21 2" fill="none" stroke={STYLE.ref.avwap_event} strokeWidth="1.3" /><line x1="1" y1="11" x2="21" y2="11" stroke={STYLE.sr.support} strokeWidth="1.1" strokeDasharray="4 2" /></>,
  }[id]
  return <svg width="22" height="12" viewBox="0 0 22 12" aria-hidden="true" data-glyph={id}>{g}</svg>
}

export const KEY = [
  'R / S tag: a price that turned the stock at least twice. Red above, green below.',
  'Blue line: a trendline touched at least 3 times. Two parallel lines: a channel. Dashed: just broken.',
  'Violet outline: the current pattern. Gold dashed: its pivot (the breakout price). Gold triangle: a setup.',
  'Green triangle under a bar: a bullish candle. Red over a bar: a bearish one. White outline: the latest candle.',
  'Grey lines: the 10 and 20 EMAs. Arrows: the turns in the cycle.',
  'Grey band: an unfilled gap. It shrinks as price fills it.',
  // r17 STRUCTURES (v6.16): the new words
  'Bear flag: a weak bounce after a sharp drop (red, its lower line is the breakdown level). Failed breakout: the first close 3%+ back under a pivot within 3 weeks of the breakout.',
  '3 weeks tight: three weekly closes within 1.5% after an advance. PEG / ER Gapper may be inferred from the quarterly rhythm of earlier reactions (said in its card).',
  // r18 (v6.17): the classic shapes now drawn
  'Rising wedge: both lines rise, the lower one faster (red, a warning beside the main read; its lower line is the breakdown level). H&S top / Inverse H&S: three peaks or troughs with the middle one furthest out, and the neckline drawn.',
  'Pennant: after a sharp run, falling highs and rising lows that close in on each other.',
  // r19 B1 (v6.18): facts on the chart
  "Pivot and Breakout cards: the breakout day's volume against its 50-day average, where it closed in the day's range, whether it opened over the pivot, whether the RS line made a new high that day, and the pivot's state (active, extended, failed) with the day it began.",
  'Fact row under the read: the 8 trend-template checks as ticks (✓ passes, ✗ misses, – no data yet: a 200-day needs 200 sessions, RS 70+ needs the nightly RS rating), the stage on the 30-week average with the week it began, and how tight the last 5 sessions are: their range as a percentile of the past year (0 = the tightest; a window holding a gap day is left out).',
  'Under a year of bars the fact row says "Short history" and the 52-week and 200-day checks are not judged; the first base can be an IPO base. Ants (12+ up days of the last 15) is said in the now chip.',
  // r19 B2 (v6.19): holding the stock, dated facts in the Cycle switch (red hollow diamond over the bar)
  'Red hollow diamond: a dated fact about holding the stock. 50-day break: the first close under the 50-day after 20+ sessions over it, on the heaviest down-day volume of that run. 10-week break: a finished week closing under the 10-week line after 6+ weeks over it.',
  'Climax run: the largest up day of the advance, on a new high after 25%+ in 15 sessions (its opening gap is said in the card). Largest down day: the biggest one-day drop since the latest breakout on the chart.',
  "Far over 200-day: the first close 70%+ over the 200-day in the current run, with its peak. Late-stage base: the 3rd base or later of the advance; the count restarts when a base undercuts the prior base's low or after a 15%+ market drop.",
  'Level 3 shows at most one of these (the strongest recent one, also said in the fact row); levels 4-5 show the rest. Pivot card "Life": forming, actionable (within 5% under the pivot), triggered, working, extended, failed or expired, each with its date. S/R cards: how many times a level was tested and when it was last touched.',
  // r19 B3 (v6.20): reference lines, their own switch "AVWAP & weekly levels"
  'Pink curve: the anchored VWAP from the latest PEG / ER Gapper / HVE day (the volume-weighted average price of every session since). Teal curve: the anchored VWAP from the 52-week high while price is 8%+ under it, else from the base low (or the undercut low when that low took out an earlier one and price came back). The card says the anchor and its date.',
  'AVWAP reclaim: when price lost an AVWAP in the last 10 sessions and sits just under it, a close back over it is the call (the chart’s levels card names it). Long-dashed red / green line tagged "W R" / "W S": a weekly swing high / low no weekly close has gone through, anchored on the day that made it.',
  'An S/R tag ending in "· W" is also a weekly swing level; "· POC" is the most traded price of the last year and "· VP" another high-volume shelf (volume by price, as the chart volume profile reads it). Level 1-2 show the AVWAPs, 3 adds one weekly level, 4 the other.',
  // r19 B6 + B7 (v6.22): level 5 sees everything; the named setups and signals switch
  'Patterns at level 5: every shape the engine found, not only the current one and the runner-up (older and weaker shapes included).',
  'Amber diamond (Setups & signals): a setup the traders name, on its bar. MA pullback (a tag of the 8 / 21 EMA or 50-day in an uptrend that closes back over it), Launch pad (price sitting on the 8, 21 and 50, bunched and turning up), MA reclaim (the first close over the 50- or 200-day after 10+ closes under, on volume), Higher low d1 / d2, Go signal, Volume dry-up, Stage 1 base.',
  'IBD / Market School signals in the same switch: Power trend (the low over the 21 EMA 10 sessions and the 21 EMA over a rising 50-day; it ends when the 21 crosses under the 50), Shakeout +3, DR buyback (a downside reversal bought back over its high), Stalling (coral, near the high: up under 0.5% on higher volume, closing low). Each has its own tick box: untick to hide it.',
  // r19 B4 (v6.21): context chips from the platform's own sources
  "Blue dot in the context line: the RS line (the close over SPY's close) made a 52-week high, dated when it was not today; 'before price' when price had not reached its own high. 'Price high, RS line 4.1% under': price closed at a 52-week high while the RS line stayed under its own.",
  "Group chip: the industry's rank among all industries (GRPS) and its change over 4 weeks; its hover gives the members over their 50- and 200-day. 'Leaders setting up': members with an RS rating of 80+ just under a Chart IQ trigger tonight.",
  "Market chip: the latest follow-through day and the Nasdaq 100 distribution-day count from the Breadth Monitor (hover: both indexes). A chip whose source is older than the chart says '(as of' its date.",
]

const UNDER_ROW = { maxWidth: '100%', padding: '1px 8px', borderRadius: 4, background: 'var(--chart-panel-bg, rgba(22,26,31,0.88))' }

/** The words on the level control: Off, then 1 (only the strongest marks) to 5 (everything the engine finds). */
export const LEVEL_WORDS = ['Off', ...Array.from({ length: SENS_LEVELS }, (_, i) => String(i + 1))]

/** One area's level: a segmented Off | 1 | 2 | 3 | 4 | 5 radio group (44 px targets in the phone sheet). Arrow keys
 * step the level. */
export function SensControl({ id, label, level, onPick, sheet = false, labelId }) {
  const h = sheet ? 44 : 24
  const step = (e) => {
    const d = e.key === 'ArrowRight' || e.key === 'ArrowUp' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowDown' ? -1 : 0
    if (!d) return
    e.preventDefault()
    const v = Math.max(0, Math.min(SENS_LEVELS, level + d))
    if (v !== level) onPick(v)
  }
  return (
    <div role="radiogroup" aria-labelledby={labelId} data-area={id} data-level={level} onKeyDown={step}
      style={{ display: 'flex', gap: 2, width: '100%', boxSizing: 'border-box' }}>
      {LEVEL_WORDS.map((w, v) => {
        const on = v === level
        return (
          <button key={w} type="button" role="radio" aria-checked={on} tabIndex={on ? 0 : -1} data-level={v}
            aria-label={v ? `${label}, level ${v}` : `${label}, off`} onClick={() => onPick(v)}
            style={{ flex: v ? '1 1 0' : '1.4 1 0', minWidth: sheet ? 44 : 0, minHeight: h, padding: 0, fontSize: sheet ? 13 : 11,
              cursor: 'pointer', borderRadius: 4, fontWeight: on ? 700 : 400,
              border: `1px solid ${on ? gold : 'var(--border, #2a2f36)'}`,
              background: on ? 'rgba(227, 179, 65, 0.18)' : 'none', color: on ? gold : 'inherit' }}>
            {w}
          </button>
        )
      })}
    </div>
  )
}

// r19 B1 (owner: "the Chart IQ panel overlaps the plan card when open"): the switches popover hangs from the read line and
// is taller than a board pane, so it covered the plan card docked at the foot of the same chart. It now ends above the
// dock (scrolling inside that room); with too little room above the dock it ends at the chart's foot instead, still
// scrolling. Measured in the same chart only (the host is the nearest ancestor that holds a plan dock).
export const SWITCHES_MIN_PX = 160
export function switchesRoom(popTop, dockTop, hostBottom, gap = 6) {
  if (popTop == null) return null
  if (dockTop != null && dockTop - popTop - gap >= SWITCHES_MIN_PX) return Math.floor(dockTop - popTop - gap)
  if (hostBottom != null) return Math.max(SWITCHES_MIN_PX, Math.floor(hostBottom - popTop - gap))
  return null
}
function useSwitchesRoom(ref, on) {
  const [room, setRoom] = useState(null)
  useLayoutEffect(() => {
    const el = ref.current
    if (!on || !el) return
    let host = el.parentElement
    while (host && !(host.querySelector && host.querySelector('[data-testid="chart-iq-plan-dock"]'))) host = host.parentElement
    if (!host) { if (room !== null) setRoom(null); return }
    const dock = host.querySelector('[data-testid="chart-iq-plan-dock"]')
    const next = switchesRoom(el.getBoundingClientRect().top, dock ? dock.getBoundingClientRect().top : null,
      host.getBoundingClientRect().bottom)
    if (next !== room) setRoom(next)
  })
  return room
}

/** r19 B7: one on/off per concept this chart has (the owner strikes the ones they do not want; saved with the levels). */
export function ConceptToggles({ data, layers, onLayer, sheet = false }) {
  const kinds = conceptKinds(data, layers)
  if (!kinds.length) return null
  const flip = (kind) => {
    const off = new Set(offKinds(layers))
    if (off.has(kind)) off.delete(kind)
    else off.add(kind)
    const next = [...off].sort()
    onLayer?.('off', next)
    saveAreas({ ...(layers || {}), off: next })
  }
  return (
    <div data-testid="chart-iq-concepts" style={{ display: 'flex', flexWrap: 'wrap', gap: '2px 10px', padding: '2px 0 0 4px' }}>
      {kinds.map((k) => (
        <label key={k.kind} style={{ ...sub, display: 'inline-flex', alignItems: 'center', gap: 4, cursor: 'pointer',
          minHeight: sheet ? 44 : 22 }}>
          <input type="checkbox" checked={k.on} onChange={() => flip(k.kind)} data-kind={k.kind} />
          {k.label}
        </label>
      ))}
    </div>
  )
}

export function ChartIqSwitches({ data, layers, onLayer, sheet = false, onDone = null, weekly = false, onPickSymbol = null }) {
  const [key, setKey] = useState(false)
  const uid = useId()
  const pick = (id, level) => {
    onLayer?.(id, level)
    saveAreas({ ...(layers || {}), [id]: level })
  }
  const ids = data && data.areas ? visibleIds(data, layers, { weekly }) : []
  const popRef = useRef(null)
  const popMax = useSwitchesRoom(popRef, !sheet)
  const body = (
    <>
      <ChartIqViewToggle layers={layers} onLayer={onLayer} sheet={sheet} />
      <div style={{ ...sub, padding: '2px 4px 4px' }} data-testid="chart-iq-levels-hint">Level 1 shows only the strongest marks; 5 shows everything Chart IQ finds.</div>
      {AREAS.map((a) => {
        const level = levelOf(layers, a.id)
        return (
          <div key={a.id} data-testid="chart-iq-area" style={{ display: 'flex', flexDirection: 'column', gap: 2, width: '100%',
            padding: '3px 4px', boxSizing: 'border-box' }}>
            <div id={`${uid}-${a.id}`} style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12 }}>
              <AreaGlyph id={a.id} />
              <span>{a.label}</span>
            </div>
            <SensControl id={a.id} label={a.label} level={level} sheet={sheet} labelId={`${uid}-${a.id}`}
              onPick={(v) => pick(a.id, v)} />
            {a.id === 'concepts' && level ? <ConceptToggles data={data} layers={layers} onLayer={onLayer} sheet={sheet} /> : null}
          </div>
        )
      })}
      <div style={{ borderTop: '1px solid var(--border, #2a2f36)', margin: '4px 0', paddingTop: 4 }}>
        <button type="button" aria-expanded={key} onClick={() => setKey((v) => !v)}
          style={{ background: 'none', border: 0, padding: '2px 4px', minHeight: 24, color: 'inherit', cursor: 'pointer', fontSize: 11 }}>
          ? What the marks mean
        </button>
        {key ? <ul data-testid="chart-iq-key" style={{ ...sub, margin: '2px 0 4px', paddingLeft: 16 }}>{KEY.map((k) => <li key={k}>{k}</li>)}</ul> : null}
      </div>
      {/* ROADMAP 6 + 7: what changed overnight on the member's names, and the names at a trigger (fetched only when opened) */}
      {data && data.areas ? <ChartIqTonight onPickSymbol={onPickSymbol} /> : null}
      {data && data.ticker ? <div style={{ padding: '0 4px' }}><ChartIqFeedback data={data} markIds={ids} /></div> : null}
      <div style={{ ...sub, padding: '4px 4px 0' }}>Education only, not advice.</div>
      {sheet && onDone ? (
        <button type="button" onClick={onDone} style={{ marginTop: 8, width: '100%', minHeight: 44, borderRadius: 6, cursor: 'pointer',
          border: '1px solid var(--border, #2a2f36)', background: 'none', color: 'inherit', fontSize: 13 }}>Done</button>
      ) : null}
    </>
  )
  if (sheet) {
    return (
      <div role="dialog" aria-label="Chart IQ switches" data-testid="chart-iq-switches" data-sheet=""
        onPointerDown={(e) => e.stopPropagation()}
        style={{ position: 'fixed', left: 0, right: 0, bottom: 0, zIndex: 1000, maxHeight: '80vh', overflowY: 'auto',
          padding: '10px 12px calc(10px + env(safe-area-inset-bottom, 0px))', background: 'var(--bg-elevated, #161a1f)',
          borderTop: '1px solid var(--border, #2a2f36)', borderRadius: '10px 10px 0 0', color: 'var(--text, #c9d1d9)',
          boxShadow: '0 -6px 24px rgba(0,0,0,0.45)' }}>
        {body}
      </div>
    )
  }
  return (
    <div ref={popRef} role="group" aria-label="Chart IQ switches" data-testid="chart-iq-switches"
      style={{ position: 'absolute', top: '100%', right: 0, marginTop: 4, width: 240, boxSizing: 'border-box', padding: 6, zIndex: 7,
        ...(popMax != null ? { maxHeight: popMax, overflowY: 'auto', overscrollBehavior: 'contain' } : null),
        background: 'var(--bg-elevated, #161a1f)', border: '1px solid var(--border, #2a2f36)', borderRadius: 6,
        color: 'var(--text, #c9d1d9)', boxShadow: '0 4px 16px rgba(0,0,0,0.35)' }}>
      {body}
    </div>
  )
}

// Under the OHLC legend: the strip measures the legend it sits beside (StockChart's `.legend`, a sibling in the same
// wrapper, whose height follows its indicator chips) and keeps 4 px below it. Without a legend it takes the old top-right
// spot, which is clear of the legend, the lookback bar and the drawing toolbar.
function useLegendTop(ref) {
  const [top, setTop] = useState(null)
  useLayoutEffect(() => {
    const el = ref.current
    const parent = el && el.parentElement
    if (!parent) return undefined
    const legend = [...parent.children].find((c) => c !== el && /(^|[\s_])legend(?![A-Za-z])/.test(String(c.className || '')))
    if (!legend) return undefined
    const upd = () => setTop(legend.offsetTop + legend.offsetHeight + 4)
    upd()
    let ro
    try { ro = new ResizeObserver(upd); ro.observe(legend) } catch { ro = null }
    return () => { try { ro && ro.disconnect() } catch { /* gone */ } }
  }, [ref])
  return top
}

export default function ChartIqPanel({ data, loading, error, layers, onLayer, onClose, notDaily = false, onShowDaily = null, weekly = false,
  onPickSymbol = null }) {
  const [open, setOpen] = useState(false)
  const ref = useRef(null)
  const touch = useTouchTier()
  const legendTop = useLegendTop(ref)
  useEffect(() => {
    if (!open) return undefined
    // a surface Escape (shortcutRegistry SURFACE_ESCAPES): a modal layer above owns the key; else close and claim it
    return registerShortcuts({ 'chartIq.panelEscape': (e) => {
      if (modalLayerOpen()) return
      e?.stopPropagation?.()
      setOpen(false)
    } })
  }, [open])
  const place = legendTop != null
    ? { top: legendTop, left: 8, maxWidth: 'calc(100% - 96px)' }
    : { top: 30, right: 72, maxWidth: 'min(640px, calc(100% - 80px))' }
  const box = {
    position: 'absolute', ...place, zIndex: 6, display: 'flex', alignItems: 'center', gap: 0, fontSize: 12, lineHeight: 1.4,
    color: 'var(--text, #c9d1d9)', background: 'var(--chart-panel-bg, rgba(22,26,31,0.88))', borderRadius: 4,
  }
  const closeBtn = onClose ? (
    <button type="button" aria-label="Turn Chart IQ off" onClick={(e) => { e.stopPropagation(); onClose() }}
      style={{ background: 'none', border: 0, color: 'inherit', cursor: 'pointer', fontSize: 14, padding: '0 6px', minHeight: 24 }}>×</button>
  ) : null
  if (notDaily) {
    return (
      <div ref={ref} style={box} data-testid="chart-iq-panel" onPointerDown={(e) => e.stopPropagation()}>
        <span style={{ padding: '3px 6px 3px 8px', whiteSpace: 'nowrap' }}><span style={{ color: gold, fontWeight: 700 }}>◆ Chart IQ</span>{' '}
          <span data-testid="chart-iq-not-daily">reads daily charts</span></span>
        {onShowDaily ? (
          <button type="button" onClick={onShowDaily}
            style={{ background: 'none', border: `1px solid ${gold}`, color: gold, borderRadius: 4, cursor: 'pointer', fontSize: 11,
              fontWeight: 700, padding: '1px 8px', minHeight: 24 }}>Show daily</button>
        ) : null}
        {closeBtn}
      </div>
    )
  }
  const v6 = !!(data && data.areas)
  const read = error ? errorText(error)
    : loading && !data ? 'reading the chart…'
      : v6 ? readLine(data, { weekly })
        : data ? String(data.thesis || '').split(/\.\s/)[0] : ''
  const asOf = data?.asof && marketHours() ? `as of ${closeLabel(data.asof)}` : ''
  return (
    <div ref={ref} style={box} data-testid="chart-iq-panel" data-chart-iq-head="" onPointerDown={(e) => e.stopPropagation()}>
      <button type="button" onClick={() => setOpen((v) => !v)} aria-expanded={open} data-testid="chart-iq-strip"
        title={read || undefined}
        style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0, flex: '1 1 auto', padding: '3px 4px 3px 8px', margin: 0,
          border: 0, background: 'none', color: 'inherit', font: 'inherit', textAlign: 'left', cursor: 'pointer' }}>
        <span style={{ color: gold, fontWeight: 700, whiteSpace: 'nowrap' }}><span aria-hidden="true">◆ </span><span>Chart IQ</span></span>
        {data && !v6 && data.engine ? <span style={sub} data-testid="chart-iq-old-engine">{data.engine} compare</span> : null}
        <span data-testid="chart-iq-read" style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis',
          ...(open && touch ? { display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', whiteSpace: 'normal' } : { whiteSpace: 'nowrap' }) }}>
          {read}
        </span>
        {asOf ? <span style={{ ...sub, whiteSpace: 'nowrap' }} data-testid="chart-iq-asof">{asOf}</span> : null}
        <span aria-hidden="true" style={{ ...sub, fontSize: 13 }}>⚙</span>
        <span style={srOnly}>{open ? 'less' : 'more'}</span>
      </button>
      {closeBtn}
      {/* the context strip (RS, group, ER clock, ADR, stretch, $ volume) hangs one line under the read; the switches
          popover takes that spot while it is open */}
      {v6 && !open && (contextItems(data).length || factItems(data).length) ? (
        <div data-testid="chart-iq-under" style={{ position: 'absolute', top: '100%', left: 0, marginTop: 2, width: 'max-content',
          maxWidth: 'min(640px, calc(100vw - 96px))', display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 1 }}>
          <ChartIqContextStrip data={data} style={UNDER_ROW} />
          {/* r19 B1: the fact row (trend template ticks, stage, tightness, short history) */}
          <ChartIqFactsRow data={data} style={UNDER_ROW} />
        </div>
      ) : null}
      {open ? <ChartIqSwitches data={data} layers={layers} onLayer={onLayer} sheet={touch} weekly={weekly} onDone={() => setOpen(false)}
        onPickSymbol={onPickSymbol ? (s) => { setOpen(false); onPickSymbol(s) } : null} /> : null}
    </div>
  )
}
