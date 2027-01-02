// The Portfolio widget's five tabs. Each is given the book (portfolioModel.js), the member's view and `f`, how a figure is written
// (hidden dollars and percentages included), so the widget and its shared picture are drawn by the same code.
import { useRef, useState } from 'react'
import CompanyLogo from '../../../../components/CompanyLogo'
import UIcon from '../../../../components/ui/UIcon'
import { ASC, ariaSortFor, DESC, nextSort, sortCaretFor } from '../../../../lib/presentation/dataGrid'
import { COLUMNS, GROUPS, shownCols, flagsOf, groupRows, monthWeeks, onPlaceholder, periodOf, sortRows, totalOf } from './portfolioModel'
import { MONTHS, NO, monthName, n } from './portfolioText'
import s from './PortfolioWidget.module.css'

const nice = (day, today) => `${MONTHS[Number(day.slice(5, 7)) - 1].slice(0, 3)} ${Number(day.slice(8, 10))}${today && day.slice(0, 4) !== today.slice(0, 4) ? `, ${day.slice(0, 4)}` : ''}`
/** What was closed in the session the prices show: "Closed today", at a weekend "Closed Dec 18". */
const closedWords = (session, today) => (session === today ? 'Closed today' : `Closed ${nice(session)}`)
const MONEY = new Set(['usd', 'usd0', 'usdSigned', 'qty'])
const tone = (v) => (v > 0 ? s.up : v < 0 ? s.down : '')
const tint = (v, full) => (v ? { background: `color-mix(in srgb, var(${v > 0 ? '--pf-up' : '--pf-down'}) ${Math.round(Math.min(1, Math.abs(v) / full) * 30 + 14)}%, var(--pf-solid))` } : undefined)

export function Seg({ value, options, onChange, label }) {
  return (
    <span className={s.seg} role="group" aria-label={label} data-shot-exclude="">
      {options.map(([v, words]) => <button key={v} type="button" aria-pressed={value === v} className={value === v ? s.on : ''} onClick={() => onChange(v)}>{words}</button>)}
    </span>
  )
}
const UNITS = [['usd', '$'], ['pct', '%']]
const Unit = ({ view, set }) => <Seg label="Show dollars or percent" value={view.unit} options={UNITS} onChange={(unit) => set({ unit })} />
const Logo = ({ sym, on }) => (on ? <CompanyLogo sym={sym} size={16} round /> : null)
const Tile = ({ label, children, color }) => <div className={s.tile}><small>{label}</small><b className={color}>{children}</b></div>
const Badge = ({ flag }) => <span className={`${s.badge} ${flag.tone ? s[flag.tone] : ''}`}>{flag.label}</span>

function TradeLine({ t, f, view, open }) {
  return (
    <button type="button" className={s.line} onClick={() => open(t.sym)}>
      <Logo sym={t.sym} on={view.logos} />
      <span className={s.grow}><b>{t.name}</b> <small>{t.dir > 0 ? 'Sold' : 'Covered'} <span>{f.qty(t.qty)}</span> at {f.price(t.ex)}, from {f.price(t.en)}</small></span>
      <span className={`${s.end} ${tone(t.pnl)}`}><b>{f.usd(t.pnl, true)}</b> <small>{f.pct(t.pct)}</small></span>
    </button>
  )
}

// ── Overview ────────────────────────────────────────────────────────────────────────────────────────────────────
const RANGE_DAYS = { '1W': 7, '1M': 31, '3M': 92 }
function Growth({ curve, view, set, f, today, session }) {
  const [hover, setHover] = useState(null)
  const box = useRef(null)
  // Counted back from the session shown, as the tiles are. From New Year's Day to the first session "YTD" had no point, and drew everything.
  const from = view.range === 'YTD' ? `${session.slice(0, 4)}-01-01` : view.range === 'ALL' ? '' : new Date(Date.parse(session) - RANGE_DAYS[view.range] * 864e5).toISOString().slice(0, 10)
  const first = curve.findIndex((p) => p.date >= from)
  const pts = curve.slice(Math.max(0, first - 1))
  const lo = Math.min(...pts.map((p) => p.value)), hi = Math.max(...pts.map((p) => p.value))
  const x = (i) => i / Math.max(1, pts.length - 1) * 600
  const path = pts.map((p, i) => `${x(i).toFixed(1)} ${(108 - (p.value - lo) / ((hi - lo) || 1) * 98).toFixed(1)}`).join('L')
  const color = pts.at(-1).value >= pts[0].value ? 'var(--pf-up)' : 'var(--pf-down)'
  const move = (e) => { const r = box.current.getBoundingClientRect(); setHover(Math.max(0, Math.min(pts.length - 1, Math.round((e.clientX - r.left) / r.width * (pts.length - 1))))) }
  const at = hover != null ? pts[hover] : null
  return (
    <>
      <div className={s.head}><span>Account growth</span>
        <span className={s.ranges} role="group" aria-label="How far back" data-shot-exclude="">{['1W', '1M', '3M', 'YTD', 'ALL'].map((r) => <button key={r} type="button" aria-pressed={view.range === r} className={view.range === r ? s.on : ''} onClick={() => set({ range: r })}>{r === 'ALL' ? 'All' : r}</button>)}</span>
      </div>
      {pts.length < 2 ? <p className={s.note}>The line starts with your next trading day.</p> : (
        <div ref={box} className={s.curve} onPointerMove={move} onPointerLeave={() => setHover(null)}>
          <svg viewBox="0 0 600 118" preserveAspectRatio="none" role="img" aria-label="Account value over time">
            <path d={`M${path}L600 118L0 118Z`} fill={color} opacity=".1" />
            <path d={`M${path}`} fill="none" stroke={color} strokeWidth="1.8" vectorEffect="non-scaling-stroke" />
          </svg>
          {at && <span className={s.tip} style={{ left: `${x(hover) / 6}%`, transform: `translateX(-${x(hover) / 6}%)` }} data-shot-exclude="">{nice(at.date, today)} <b>{f.usd(at.value)}</b></span>}
        </div>
      )}
    </>
  )
}

export function Overview({ book, view, set, f, today, session, edit, setBalance }) {
  const day = periodOf(book, 'day', session)
  const closed = book.closedToday.reduce((a, t) => a + (t.pnl || 0), 0)
  const long = book.rows.reduce((a, r) => a + (r.dir > 0 ? r.value || 0 : 0), 0)
  const flags = book.rows.flatMap((r) => flagsOf(r, r.earn, { hidePct: f.hidePct }).map((flag) => ({ r, flag })))
  return (
    <div className={s.pad}>
      <div className={s.hero}>
        <div>
          <p>Account value</p>
          <strong>{f.usd(book.value, false, 2)}</strong>
          <em className={tone(day.v)}><span>{f.usd(day.v, true, 2)}</span>{day.v != null && ` (${f.pct(day.pct)})`} today</em>
        </div>
        <Unit view={view} set={set} />
      </div>
      <div className={s.tiles}>
        {[['day', 'Today', 2], ['week', 'This week', 3], ['month', 'This month', 6], ['year', 'This year', 30]].map(([k, label, full]) => {
          const p = periodOf(book, k, session)
          return (
            <button key={k} type="button" className={s.tile} style={tint(p.pct ?? p.v, full)} title="Switch between dollars and percent" onClick={() => set({ unit: view.unit === 'usd' ? 'pct' : 'usd' })}>
              <small data-since={p.since ? '' : undefined}>{label}{p.since && <i> since {nice(p.since, session)}</i>}</small>
              <b>{view.unit === 'usd' ? f.usd(p.v, true) : f.pct(p.pct)}</b>
            </button>
          )
        })}
      </div>
      <Growth curve={book.curve} view={view} set={set} f={f} today={today} session={session} />
      <div className={s.kv}>
        <Tile label="Open P&L" color={tone(book.open)}>{f.usd(book.open, true)}</Tile>
        <Tile label={closedWords(session, today)} color={tone(closed)}>{f.usd(closed, true)}</Tile>
        <Tile label="Cash">{f.usd(book.cash)}</Tile>
        <Tile label="Invested">{book.value > 0 ? f.pct(long / book.value * 100, false, 0) : NO}</Tile>
        <Tile label="Positions">{book.rows.length}</Tile>
      </div>
      {flags.length > 0 && <div className={s.head}><span>Heads-up</span></div>}
      <div className={s.bleed}>
        {flags.map(({ r, flag }) => (
          <button key={r.id + flag.label} type="button" className={s.line} onClick={() => edit(r)}>
            <Logo sym={r.sym} on={view.logos} /><span className={s.grow}>{flag.words}</span><Badge flag={flag} />
          </button>
        ))}
      </div>
      {book.books.filter((b) => onPlaceholder(b.account)).map((b) => <p key={b.account.id} className={s.note} data-shot-exclude="">{b.account.name} is counted from a made-up {f.usd(b.account.startingBalance)} start. <button type="button" onClick={() => setBalance(b.account.id)}>Set the real balance</button></p>)}
      {book.typed && <p className={s.note} data-shot-exclude="">For accounts you type in yourself, a trade counts on the day it closed.</p>}
    </div>
  )
}

// ── Positions ───────────────────────────────────────────────────────────────────────────────────────────────────
const wide = (c) => ({ width: `calc(${COLUMNS[c].w}px * var(--pf-s))` })
export function Positions({ book, view, set, f, today, session, open, menu, linked, add }) {
  const rows = sortRows(book.rows.filter((r) => view.side === 'all' || r.side === view.side), view.sort)
  const groups = groupRows(rows, view.group)
  const press = (key) => set({ sort: nextSort(view.sort, key, (k) => (k === 'sym' || COLUMNS[k].left ? ASC : DESC)) })
  const arrow = (key) => { const mark = sortCaretFor(view.sort, key); return mark && ` ${mark}` }
  const sorted = (key) => ariaSortFor(view.sort, key)
  const keys = (e, r) => {
    if (e.target !== e.currentTarget) return
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(r.sym); return }
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
    e.preventDefault(); e.stopPropagation()
    const all = [...e.currentTarget.parentElement.querySelectorAll('[data-pf-row]')]
    const next = all[all.indexOf(e.currentTarget) + (e.key === 'ArrowDown' ? 1 : -1)]
    if (next) { next.focus(); open(next.dataset.pfRow) }
  }
  const cell = (r, c) => {
    const col = COLUMNS[c], v = col.get(r)
    return <span key={c} role="cell" className={`${col.left ? s.left : ''} ${col.tone ? tone(v) : ''}`} style={wide(c)} title={c === 'notes' && v ? v : undefined}>{f.write(col.kind, v)}</span>
  }
  const totals = (name, list, cls) => (
    <div key={`t${name}`} role="row" className={`${s.tr} ${cls}`}>
      <span role="cell" className={s.sym}>{name}</span>
      {view.cols.map((c) => { const v = totalOf(c, list); const col = COLUMNS[c]; return <span key={c} role="cell" className={col.tone ? tone(v) : ''} style={wide(c)}>{v == null ? '' : f.write(col.kind, v)}</span> })}
      <i className={s.dots} />
    </div>
  )
  return (
    <>
      <div className={s.bar} data-shot-exclude="">
        <button type="button" className={s.pick} aria-haspopup="menu" onClick={(e) => menu('group', e.currentTarget)}><span>Group: {GROUPS[view.group]}</span><UIcon name="chevronDown" size={12} gold={false} /></button>
        <Seg label="Which side" value={view.side} options={[['all', 'All'], ['Long', 'Long'], ['Short', 'Short']]} onChange={(side) => set({ side })} />
        <button type="button" className={s.add} onClick={add}><UIcon name="plus" size={12} gold={false} />Add position</button>
      </div>
      <div className={s.table} role="table" aria-label="Open positions">
        <div role="row" className={`${s.tr} ${s.th}`}>
          <span role="columnheader" aria-sort={sorted('sym')} className={s.sym}><button type="button" className={view.sort.key === 'sym' ? s.on : ''} onClick={() => press('sym')}>Symbol{arrow('sym')}</button></span>
          {view.cols.map((c) => <span key={c} role="columnheader" aria-sort={sorted(c)} className={COLUMNS[c].left ? s.left : ''} style={wide(c)}><button type="button" className={view.sort.key === c ? s.on : ''} onClick={() => press(c)}>{COLUMNS[c].label}{arrow(c)}</button></span>)}
          <button type="button" className={s.dots} aria-haspopup="menu" aria-label="Choose columns" title="Choose columns" onClick={(e) => menu('columns', e.currentTarget)}><UIcon name="plus" size={13} gold={false} /></button>
        </div>
        {groups.map((g) => [
          g.name != null && totals(`${g.name} (${g.rows.length})`, g.rows, s.group),
          ...g.rows.map((r) => {
            const flags = flagsOf(r, r.earn, { hidePct: f.hidePct })
            return (
              <div key={r.id} role="row" tabIndex={0} data-pf-row={r.sym} data-row-key={r.id} className={`${s.tr} ${s.go} ${linked === r.sym ? s.sel : ''}`}
                /* touch-menu: the row's own ⋯ button opens the same menu */
                onClick={() => open(r.sym)} onKeyDown={(e) => keys(e, r)} onContextMenu={(e) => { e.preventDefault(); menu('row', e.currentTarget.lastElementChild, r) }}>
                <span role="cell" className={s.sym} title={r.kind === 'option' ? r.name : undefined}><Logo sym={r.sym} on={view.logos} /><span className={s.name}>{r.name}</span>{flags[0] && <span title={flags.map((x) => x.words).join('. ')}><Badge flag={flags[0]} /></span>}</span>
                {view.cols.map((c) => cell(r, c))}
                <button type="button" className={s.dots} aria-haspopup="menu" aria-label={`${r.name} options`} onClick={(e) => { e.stopPropagation(); menu('row', e.currentTarget, r) }}><UIcon name="more" size={14} gold={false} /></button>
              </div>
            )
          }),
        ])}
        {rows.length > 0 ? totals('Total', rows, s.sum) : <p className={s.none}>{book.rows.length ? 'None on this side.' : 'No open positions.'}</p>}
      </div>
      {book.closedToday.length > 0 && <div className={s.stuck}><div className={`${s.head} ${s.inset}`}><span>{closedWords(session, today)}</span></div>{book.closedToday.map((t) => <TradeLine key={t.id} t={t} f={f} view={view} open={open} />)}</div>}
    </>
  )
}

/** The Positions tab for its picture: one row a position, no total, drawn by the same list picture as a Watchlist. */
export function PositionsPicture({ book, view: chosen, f, today, session }) {
  const view = { ...chosen, cols: shownCols(chosen, f) }
  const rows = sortRows(book.rows.filter((r) => view.side === 'all' || r.side === view.side), view.sort)
  return (
    <>
      {groupRows(rows, view.group).flatMap((g) => [
        g.name != null && <div key={`g${g.name}`} className={s.picHead}>{g.name}</div>,
        ...g.rows.map((r) => {
          const flag = flagsOf(r, r.earn, { hidePct: f.hidePct })[0]
          return (
            <div key={r.id} data-watch-sym={r.sym} style={{ display: 'flex' }}>
              <span className={s.picSym}>{view.logos && <span><Logo sym={r.sym} on /></span>}<span>{r.name}</span>{flag && <i className={`${s.badge} ${s[flag.tone] || ''}`}>{flag.label}</i>}</span>
              {view.cols.map((c) => { const col = COLUMNS[c], v = col.get(r); return <span key={c} className={col.tone && tone(v) ? `${s.picBold} ${tone(v)}` : s.picCell}>{f.write(col.kind, v)}</span> })}
            </div>
          )
        }),
      ])}
      {book.closedToday.length > 0 && <div className={s.picHead}>{closedWords(session, today)}</div>}
      {book.closedToday.map((t) => <div key={t.id} className={s.picLine}><TradeLine t={t} f={f} view={view} open={() => {}} /></div>)}
    </>
  )
}

// ── Calendar ────────────────────────────────────────────────────────────────────────────────────────────────────
const shiftMonth = (m, by) => { const d = new Date(Date.UTC(Number(m.slice(0, 4)), Number(m.slice(5, 7)) - 1 + by, 1)); return d.toISOString().slice(0, 7) }
export function Calendar({ book, view, set, f, today, session, open, month: at, setMonth, day, setDay }) {
  const month = at || session.slice(0, 7)
  const weeks = monthWeeks(book.days, month, session)
  const known = weeks.flatMap((w) => w.cells).filter((c) => c.v != null)
  const total = known.reduce((a, c) => a + c.v, 0)
  // In percent as the overview's tiles have it (periodOf): of what the account was worth at the end without what it made, so money put in counts.
  const worth = (v, d) => { const p = book.curve.filter((x) => x.date <= d).at(-1); return p ? p.value - v : 0 }
  const pctOf = (v, d) => (worth(v, d) > 0 ? v / worth(v, d) * 100 : null)
  const show = (v, d) => (view.unit === 'usd' ? f.usd(v, true, 0) : f.pct(pctOf(v, d)))
  const first = [...book.days.keys()].sort()[0]?.slice(0, 7) || month
  const go = (by) => { setMonth(shiftMonth(month, by)); setDay(null) }
  // The session shown holds all that was closed since it began: between midnight and 4:00 also what is dated the new day.
  const trades = !day ? [] : day === session ? book.closedToday : book.done.filter((t) => t.closed < session && t.day === day)
  const dayV = day ? book.days.get(day) || 0 : 0
  const fromTrades = trades.reduce((a, t) => a + (t.pnl || 0), 0)
  // ⛔ (2027-01-02) The day of a linked account is how far its value moved. Of a trade held for longer only its last day is in that, while its line
  // has all it made: what is left between the two is nobody's result ("Everything else that day -$2,800" beside a sale that had made $3,000).
  // Of shares typed in by hand that holds for the session shown, which counts them from the close before; a day that is over has all they made.
  const linked = new Set(book.books.filter((b) => b.broker).map((b) => b.account.id))
  const older = trades.some((t) => (linked.has(t.accountId) || (day === session && t.kind === 'share')) && t.opened !== t.closed)
  return (
    <div className={s.pad}>
      <div className={s.nav}>
        <button type="button" className={s.icon} disabled={month <= first} onClick={() => go(-1)} aria-label="Previous month"><UIcon name="chevronLeft" size={14} gold={false} /></button>
        <b>{monthName(month)}</b>
        <button type="button" className={s.icon} disabled={month >= session.slice(0, 7)} onClick={() => go(1)} aria-label="Next month"><UIcon name="chevronRight" size={14} gold={false} /></button>
        <Unit view={view} set={set} />
      </div>
      <div className={s.cal}>
        {['Mon', 'Tue', 'Wed', 'Thu', 'Fri', ''].map((d) => <small key={d}>{d}</small>)}
        {weeks.map((w) => [
          ...w.cells.map((c) => (c.v == null
            ? <div key={c.day} className={`${s.day} ${s.off}`}><small>{c.n}</small></div>
            : <button key={c.day} type="button" className={`${s.day} ${day === c.day ? s.picked : ''}`} style={tint(pctOf(c.v, c.day) ?? c.v, 2)} onClick={() => setDay(day === c.day ? null : c.day)}><small>{c.n}</small><b>{show(c.v, c.day)}</b></button>)),
          <div key={`w${w.cells[0].day}`} className={`${s.day} ${s.week}`}><small>Week</small><b className={tone(w.v)}>{w.v == null ? '' : show(w.v, w.cells.filter((c) => c.v != null).at(-1).day)}</b></div>,
        ])}
      </div>
      <div className={`${s.kv} ${s.three}`}>
        <Tile label={monthName(month).split(' ')[0]} color={tone(total)}>{show(total, `${month}-31`)}</Tile>
        <Tile label="Green days">{known.filter((c) => c.v > 0).length}</Tile>
        <Tile label="Red days">{known.filter((c) => c.v < 0).length}</Tile>
      </div>
      {day ? (
        <>
          <div className={s.head}><span>{nice(day, today)}</span><span className={tone(dayV)}>{f.usd(dayV, true)}</span></div>
          <div className={s.bleed}>
            {trades.map((t) => <TradeLine key={t.id} t={t} f={f} view={view} open={open} />)}
            {older && <p className={s.none}>A trade shows all it made. The day counts only what it did that day.</p>}
            {book.linked && !older && Math.abs(dayV - fromTrades) >= 0.005 && <div className={s.line}><span className={s.grow}>Everything else that day</span><b className={tone(dayV - fromTrades)}>{f.usd(dayV - fromTrades, true)}</b></div>}
            {!trades.length && <p className={s.none}>No trades closed that day.</p>}
          </div>
        </>
      ) : <p className={s.note} data-shot-exclude="">Pick a day to see its trades.</p>}
    </div>
  )
}

// ── Activity ────────────────────────────────────────────────────────────────────────────────────────────────────
const PAGE = 60
export function Activity({ book, view, set, f, today, open, edit, find, setFind }) {
  const [many, setMany] = useState(PAGE)
  const q = find.trim().toUpperCase()
  const all = [
    ...book.rows.map((r) => ({ kind: 'opened', day: r.opened, id: `r${r.id}`, sym: r.sym, x: r })),
    ...book.done.flatMap((t) => [{ kind: 'closed', day: t.closed, id: `c${t.id}`, sym: t.sym, x: t }, { kind: 'opened', day: t.opened, id: `d${t.id}`, sym: t.sym, x: { ...t, avg: t.en, account: book.names.get(t.accountId) } }]),
  ].filter((e) => e.day && (view.act === 'all' || view.act === e.kind) && (!q || e.sym.includes(q))).sort((a, b) => (a.day < b.day ? 1 : a.day > b.day ? -1 : 0))
  return (
    <>
      <div className={s.bar} data-shot-exclude="">
        <Seg label="Opened or closed" value={view.act} options={[['all', 'All'], ['opened', 'Opened'], ['closed', 'Closed']]} onChange={(act) => set({ act })} />
        <input className={s.find} value={find} onChange={(e) => setFind(e.target.value)} onKeyDown={(e) => e.stopPropagation()} placeholder="Symbol" aria-label="Filter by symbol" />
      </div>
      {all.slice(0, many).map((e, i) => (
        <div key={e.id}>
          {e.day !== all[i - 1]?.day && <div className={`${s.head} ${s.inset} ${s.dayHead}`}><span>{e.day === today ? 'Today' : nice(e.day, today)}</span></div>}
          {e.kind === 'closed' ? <TradeLine t={e.x} f={f} view={view} open={open} /> : (
            <button type="button" className={s.line} onClick={() => open(e.sym)} onDoubleClick={() => e.x.raw && edit(e.x)}>
              <Logo sym={e.sym} on={view.logos} />
              <span className={s.grow}><b>{e.x.name}</b> <small>{e.x.dir > 0 ? 'Bought' : 'Sold short'} <span>{f.qty(e.x.qty)}</span> at {f.price(e.x.avg)}</small></span>
              <small className={s.end}>{e.x.account}</small>
            </button>
          )}
        </div>
      ))}
      {!all.length && <p className={s.none}>{q || view.act !== 'all' ? 'Nothing matches.' : 'No trades yet.'}</p>}
      {all.length > many && <button type="button" className={s.more} data-shot-exclude="" onClick={() => setMany(many + PAGE)}>Show more</button>}
    </>
  )
}

// ── Risk ────────────────────────────────────────────────────────────────────────────────────────────────────────
export function Risk({ book, view, f, edit }) {
  const shares = book.rows.filter((r) => r.kind === 'share'), options = book.rows.length - shares.length
  const lose = shares.reduce((a, r) => a + (r.risk || 0), 0)
  const none = shares.filter((r) => r.stop == null), past = shares.filter((r) => r.past != null)
  const locked = shares.reduce((a, r) => a + (r.locked || 0), 0)
  const names = (list) => <b>{list.slice(0, 6).map((r) => r.sym).join(', ')}{list.length > 6 ? ` and ${list.length - 6} more` : ''}</b>
  const side = (dir) => book.rows.reduce((a, r) => a + (r.dir === dir ? r.value || 0 : 0), 0)
  const long = side(1), short = side(-1), of = (v) => (book.value > 0 ? v / book.value * 100 : null)
  const big = [...book.rows].sort((a, b) => (b.value || 0) - (a.value || 0))[0]
  const themes = groupRows(book.rows, 'theme').map((g) => ({ name: g.name, v: g.rows.reduce((a, r) => a + (r.value || 0), 0) })).sort((a, b) => b.v - a.v)
  if (!book.rows.length) return <p className={s.none}>Nothing is open, so nothing is at risk.</p>
  return (
    <div className={s.pad}>
      <div className={`${s.kv} ${s.four}`}>
        <Tile label="If every stop hits">{f.usd(-lose)}</Tile>
        <Tile label="Of your account">{f.pct(of(lose), false, 1)}</Tile>
        <Tile label="Locked in by stops" color={tone(locked)}>{f.usd(locked, true)}</Tile>
        <Tile label="Biggest position">{big?.sym} {f.pct(big?.weight, false, 0)}</Tile>
      </div>
      {past.length > 0 && <p className={s.note}>{names(past)} {past.length > 1 ? 'are' : 'is'} past {past.length > 1 ? 'their stops' : 'its stop'} and still open, so {past.length > 1 ? 'they are' : 'it is'} not counted.</p>}
      {none.length > 0 && <p className={s.note}>{names(none)} {none.length > 1 ? 'have' : 'has'} no stop, so {none.length > 1 ? 'they are' : 'it is'} not counted. <button type="button" data-shot-exclude="" onClick={() => edit(none[0])}>Add one</button></p>}
      {options > 0 && <p className={s.note}>Options are not counted in “If every stop hits”.</p>}
      <div className={s.head}><span>Long and short</span><span>{f.pct(of(long), false, 0)} long, {f.pct(of(short), false, 0)} short</span></div>
      <div className={s.meter}><i style={{ width: `${long / (long + short || 1) * 100}%`, background: 'var(--pf-up)' }} /><i style={{ width: `${short / (long + short || 1) * 100}%`, background: 'var(--pf-down)' }} /></div>
      <div className={s.head}><span>By theme</span></div>
      {themes.map((t) => <div key={t.name} className={s.theme}><span>{t.name}</span><div className={s.meter}><i style={{ width: `${t.v / (themes[0].v || 1) * 100}%` }} /></div><b>{f.pct(of(t.v), false, 0)}</b></div>)}
      <div className={s.head}><span>Risk by position</span></div>
      <div className={s.bleed}>
        {[...shares].sort((a, b) => (b.past != null) - (a.past != null) || (b.risk ?? -1) - (a.risk ?? -1)).map((r) => (
          <button key={r.id} type="button" className={s.line} onClick={() => edit(r)}>
            <Logo sym={r.sym} on={view.logos} />
            <span className={s.grow}><b>{r.sym}</b> <small>{r.stop == null ? 'no stop' : `stop ${f.price(r.stop)}${r.sdist == null ? '' : `, ${n(r.sdist, 1)}% ${r.sdist < 0 ? 'past' : 'away'}`}`}</small></span>
            <span className={s.end}>
              {r.locked != null && <small className={s.up}><span>{f.usd(r.locked, true)}</span> locked in</small>}{' '}
              {r.past != null ? <b className={s.down}><span>{f.usd(r.past)}</span> past stop</b> : <b>{f.usd(r.risk)}</b>}
            </span>
          </button>
        ))}
      </div>
    </div>
  )
}
