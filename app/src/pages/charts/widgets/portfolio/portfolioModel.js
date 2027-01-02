// The Portfolio widget's figures, worked out from what the Journal already serves. Pure: no fetching, no React.
//
//   buildBook(input) → { rows, closedToday, value, today, days, curve, … } over the accounts the member picked.
//
// A broker account is worth what the broker says (accountHeadline.js), and its past days are the steps of its own daily value with
// deposits and withdrawals taken out. An account typed in by hand has no daily value: it is the balance it started with, what closed
// since and what is open now, and a closed trade counts on the day it closed.
import { sortRows as sortGrid } from '../../../../lib/presentation/dataGrid/gridSort'
import { isPairShaped } from '../../../../lib/pairShape'
import { serverNow } from '../../../../lib/serverClock'
import { activeStop, stopInProfit, brokerLiveSummary, countsFromFill, currentPriceFor, dayPctAt, knownCloseBefore, marksAreOf, openedTodayFill, preferBrokerMarks, realStop, sessionOf, todayReferenceFor } from '../../../../lib/journal-2-0'
import { isBrokerAccount, resolveHeadlineEquity } from '../../../journal-2-0/lib/accountHeadline'
import { optionToRow } from '../../../journal-2-0/lib/openBook'
import { strategyFace } from '../../../journal-2-0/lib/optionCalcs'
import { tradeDay } from '../../../journal-2-0/lib/tradingDay'
import { netOf } from '../../../journal-2-0/lib/tradeLog'

const fin = Number.isFinite
const add = (a, b) => (fin(a) ? a : 0) + (fin(b) ? b : 0)
const sum = (list, f) => list.reduce((s, x) => add(s, f(x)), 0)

// ── days ────────────────────────────────────────────────────────────────────────────────────────────────────────
const at = (day) => new Date(`${day}T12:00:00Z`)
const iso = (d) => d.toISOString().slice(0, 10)
export const addDays = (day, n) => { const d = at(day); d.setUTCDate(d.getUTCDate() + n); return iso(d) }
// A day without trading counts as the last one before it: Saturday and Sunday (the calendar has five columns), and a holiday.
export { sessionOf }
// The calendar cell of a sale: its own day, and Friday's for a weekend's. Not the session before a holiday: what was sold, or typed in,
// on January 2 was then missing from the new year.
const weekdayOf = (day) => addDays(day, [-2, 0, 0, 0, 0, 0, -1][at(day).getUTCDay()])
export const mondayOf = (day) => addDays(day, -((at(day).getUTCDay() + 6) % 7))
export const daysBetween = (a, b) => Math.max(0, Math.round((at(b) - at(a)) / 864e5))

/** Where each period starts, given the day it is. */
export const periodStart = (key, today) => {
  const day = sessionOf(today)
  return { day, week: mondayOf(day), month: `${day.slice(0, 7)}-01`, year: `${day.slice(0, 4)}-01-01` }[key]
}

// ── rows ────────────────────────────────────────────────────────────────────────────────────────────────────────
/** One open position as a row. `ctx`: { prices, today, prefer } */
export function shareRow(p, { prices, today, prefer = false }) {
  const dir = p.side === 'Short' ? -1 : 1
  const snap = prices?.[p.symbol]
  const px = currentPriceFor(p, prices, prefer) ?? null
  const ref = (fin(snap?.price) || prefer) ? todayReferenceFor(p, snap, today, prefer) : undefined
  const stop = realStop(p)
  const first = realStop({ ...p, raiseToBreakeven: false })
  const each = first == null ? null : Math.abs(p.entryPrice - first)      // R stays on the stop it was opened with
  const has = fin(px), chg = dayPctAt(px, p, snap, today, prefer)
  return {
    id: p.id, kind: 'share', raw: p, accountId: p.accountId, broker: p.source === 'broker', sym: p.symbol, name: p.symbol, dir,
    side: dir > 0 ? 'Long' : 'Short', qty: p.shares, avg: p.entryPrice, px, stop,
    opened: p.entryEstimated ? null : String(p.entryDate || '').slice(0, 10) || null,
    value: has ? px * p.shares : null,
    pnl: has ? dir * p.shares * (px - p.entryPrice) : null,
    cost: Math.abs(p.entryPrice * p.shares),
    pct: has && p.entryPrice ? (dir * (px - p.entryPrice)) / p.entryPrice * 100 : null,
    day: has && fin(ref) ? dir * p.shares * (px - ref) : null,
    chg: fin(chg) ? chg : null,
    sdist: has && stop != null && px ? (dir * (px - stop)) / px * 100 : null,
    r: has && each ? (dir * (px - p.entryPrice)) / each : null,
    // given back from here if the stop hits. Past the stop there is no such figure: it did not get the member out.
    risk: has && stop != null && dir * (px - stop) > 0 ? dir * p.shares * (px - stop) : null,
    past: has && stop != null && dir * (px - stop) <= 0 ? dir * p.shares * (stop - px) : null,
    locked: stop != null && dir * (stop - p.entryPrice) > 0 && !(has && dir * (px - stop) <= 0) ? dir * p.shares * (stop - p.entryPrice) : null,
    setup: p.setup || '', notes: p.notes || '',
  }
}

/** The day an option was opened, or null: of one that was only seen in the broker's list, nobody knows since when it was held. */
const openedOn = (s) => (s.entryEstimated ? null : String(s.entryDate || '').slice(0, 10) || null)

/** An open option strategy as a row. It has no stop, no R and no chart of its own: a press opens its stock. */
export function optionRow(s, { marks, today }) {
  const o = optionToRow(s, marks)
  const dir = o.sideKind === 'long' ? 1 : -1
  const live = marks?.[s.id]
  let day = null
  if (fin(live?.currentValue) && fin(live?.prevCloseValue)) {
    const opened = openedTodayFill({ entryDate: s.entryDate, entryEstimated: live.entryEstimated === true }, today)
    day = live.currentValue - (opened && fin(s.netEntry) ? s.netEntry : live.prevCloseValue)
  }
  return {
    id: s.id, kind: 'option', raw: s, accountId: s.accountId, broker: s.source === 'broker', sym: s.underlying, name: o.symbol, dir, side: dir > 0 ? 'Long' : 'Short',
    qty: o.shares, avg: o.entryPrice, px: o.optCurrent, stop: null, opened: openedOn(s),
    value: o.optMarketValue, pnl: o.optPnlDollar, cost: Math.abs(s.netEntry || 0), pct: o.optPnlPercent == null ? null : o.optPnlPercent * 100, day, chg: null, sdist: null, r: null, risk: null,
    setup: s.setup || '', notes: s.notes || '',
  }
}

/** A finished trade, of shares or options, as one line. `day`: the calendar cell it stands in. `coinDay`, only of a coin: the day it was sold
 *  on in London, where its day turns at midnight; of a date typed in without a time, that date. `leg`, only of an option exercised or
 *  assigned: its contract. */
export function doneTrade(t, kind = 'share') {
  if (kind === 'option') {
    const f = strategyFace(t)
    const day = tradeDay(t.closedAt)
    const pnl = fin(t.pnlDollar) ? t.pnlDollar : null
    return { id: `o${t.id}`, kind, accountId: t.accountId, sym: t.underlying, name: f.symbol, dir: f.long ? 1 : -1, qty: f.contracts, en: f.entryPrice, ex: f.exitPrice, opened: openedOn(t), closed: day, day: day && weekdayOf(day), assigned: t.status === 'assigned', leg: t.status !== 'expired' && t.netExit === 0 && t.legs?.length === 1 ? t.legs[0] : null, pnl, pct: pnl != null && t.netEntry ? pnl / Math.abs(t.netEntry) * 100 : null }
  }
  const closed = tradeDay(t.exitDate), coin = isPairShaped(t.symbol)
  return { id: t.id, kind, accountId: t.accountId, sym: t.symbol, name: t.symbol, dir: t.side === 'Short' ? -1 : 1, qty: t.shares, en: t.entryPrice, ex: t.exitPrice, entry: t.entryDate, opened: tradeDay(t.entryDate), closed, day: closed && weekdayOf(closed), coinDay: coin && closed ? t.exitDate.slice(0, 10) : null, pnl: netOf(t), pct: t.entryPrice ? (t.side === 'Short' ? -1 : 1) * (t.exitPrice - t.entryPrice) / t.entryPrice * 100 : null }
}

/** A coin sold before its present day began, at midnight in London: from then on it is a past trade. Its row's `prev_close` is a close from
 *  after the sale (one sold on Friday with a gain was a loss "today" on Sunday), and what it ever made is not what today did. */
const coinIsPast = (t) => t.coinDay != null && t.coinDay < new Date(serverNow()).toISOString().slice(0, 10)

/** An option of a linked account that ended at 0: exercised, assigned, or sold for $0.00. `was`: its stock's close before. It takes back what it
 *  was worth then, as far as the stock stood beyond the strike. Its shares come (`way` 1) or go (-1) at the strike, and where their own line says
 *  so, that is all: closed at the strike, or opened in this session. The others joined shares held for longer (one holding is one row), or nobody
 *  knows their fill or sale: they count from the close before or not at all, and the way from there to the strike is added. */
function endedAtZero(t, was, snap, today, held, sold) {
  const { strike } = t.leg, up = t.leg.contractType === 'call' ? 1 : -1, way = up * t.dir, all = t.qty * 100
  const at = (price) => Math.abs(price - strike) < 0.01, beyond = (price) => up * (price - strike) > 0
  const rows = held.filter((p) => p.source === 'broker' && p.symbol === t.sym), shares = sold.filter((x) => x.kind === 'share' && x.sym === t.sym)
  const struck = shares.filter((x) => x.dir !== way && at(x.ex))
  const fresh = [
    ...rows.filter((p) => (p.side === 'Short' ? -1 : 1) === way && countsFromFill(p, snap, today)).map((p) => ({ qty: p.shares, en: p.entryPrice })),
    ...shares.filter((x) => x.dir === way && openedTodayFill({ entryDate: x.entry }, today)),
  ]
  const back = t.opened >= today ? t.pnl : t.dir * all * Math.min(0, up * (strike - was))
  // Did shares come or go at all? Otherwise it was sold for $0.00. An exercise on a Friday can be dated Monday, when the stock stands beyond the strike no more.
  if (!(t.assigned || beyond(snap.price) || struck.length || fresh.some((x) => at(x.en)) || (beyond(was) && (rows.length || shares.length)))) return t.opened >= sessionOf(addDays(today, -1)) ? t.pnl : back
  return back + way * Math.max(0, all - sum([...struck, ...fresh], (x) => x.qty)) * (was - strike)
}

/** What a trade closed today did to the day: from where the stock's own day started, or from the entry when it was opened today too.
 *  `linked`: the account's past days are its broker's own values. `held`, `sold`: its open positions, and all it closed today. */
export function closedTodayMove(t, prices, today, linked = false, held = [], sold = []) {
  if (t.pnl == null || coinIsPast(t)) return 0
  const inOneDay = t.coinDay ? t.opened >= t.closed || openedTodayFill({ entryDate: t.entry }, t.coinDay, true) : openedTodayFill({ entryDate: t.entry }, today)
  if (inOneDay) return t.pnl
  // ⛔ (2027-01-01) What an option made on the days before is in those days already, and nobody knows its close before once it is sold: a
  // linked account said +$5,000 "today" for a call that had made $100 that day. Held for one night only, all it made counts: nobody can tell
  // the two days apart, and $0.00 is farther off. The rest comes with the broker's value at the next session.
  if (t.kind === 'option') {
    const snap = prices?.[t.sym], was = linked && t.leg ? knownCloseBefore(snap, today) : null
    if (was > 0) return endedAtZero(t, was, snap, today, held, sold)
    return !linked || t.opened >= sessionOf(addDays(today, -1)) ? t.pnl : 0
  }
  // ⛔ (2027-01-01) Where nobody knows the close before, nothing, as for shares still held. With the trade's whole result here, BRK-B held
  // since January and sold on a Friday said +$450 "today" all weekend.
  const from = knownCloseBefore(prices?.[t.sym], today)
  return from > 0 && fin(t.ex) && fin(t.qty) ? t.dir * t.qty * (t.ex - from) : 0
}

// ── one account ─────────────────────────────────────────────────────────────────────────────────────────────────
/** A broker account's past days: how far its value moved from one reading to the next, without the money put in or taken out. */
export function brokerDays(perf, today) {
  const s = (perf?.equitySeries || []).filter((p) => p?.date && fin(p.value) && p.date < sessionOf(today))
  const flows = (perf?.flows || []).filter((f) => f?.date && fin(f.amount) && f.isExternal !== false)
  const days = new Map()
  for (let i = 1; i < s.length; i++) {
    const moved = flows.filter((f) => f.date > s[i - 1].date && f.date <= s[i].date).reduce((a, f) => a + f.amount, 0)
    const day = sessionOf(s[i].date)
    days.set(day, add(days.get(day), s[i].value - s[i - 1].value - moved))
  }
  return { days, since: s[0]?.date || null, points: s }
}

/** What the day did, or null: something is open, nothing of it has a price of now, and nothing was closed. $0.00 would say that it did nothing. */
const dayOf = (rows, today) => (rows.length && !today && rows.every((r) => r.day == null) ? null : today)

function accountBook(account, ctx) {
  const mine = (list) => list.filter((x) => x.accountId === account.id)
  const positions = mine(ctx.positions), options = mine(ctx.options).filter((s) => s.status === 'open')
  const broker = isBrokerAccount(account)
  const done = [...mine(ctx.trades).filter((t) => !t.analyticsExcluded).map((t) => doneTrade(t)), ...mine(ctx.options).filter((s) => s.closedAt).map((s) => doneTrade(s, 'option'))].filter((t) => t.closed)
    .map((t) => (broker ? { ...t, day: sessionOf(t.closed) } : t))      // its days are sessions (brokerDays), and so are its sales'
  const prefer = broker && preferBrokerMarks(account, ctx.sessionClosed, ctx.lastClosedSessionET) && marksAreOf(positions, ctx.lastClosedSessionET)
  const rows = [...positions.map((p) => shareRow(p, { ...ctx, prefer })), ...options.map((s) => optionRow(s, ctx))]
  const closedToday = done.filter((t) => t.closed >= ctx.today)      // put in by hand with the weekend's date: the session before it
  const realized = sum(closedToday, (t) => closedTodayMove(t, ctx.prices, ctx.today, broker, positions, closedToday))
  const now = sessionOf(ctx.today)
  if (broker) {
    const live = brokerLiveSummary(account, positions, options, ctx.prices, ctx.today, ctx.marks, prefer)
    const past = brokerDays(ctx.perf?.[account.id], ctx.today)
    const value = resolveHeadlineEquity({ brokerTotalEquity: account.brokerTotalEquity, liveNetLiq: live.netLiq, perfBase: past.points.at(-1)?.value })
    // What was sold in the session, and the options that ended in it, are in `live` already: the server tells of them from the broker's records,
    // and one sentence for both places is what they stand on (2027-01-02). A server from before that says nothing, and then the trades do.
    const today = account.closedInSession ? live.today : live.today + realized
    past.days.set(now, today)
    return { account, broker, rows, done, closedToday, value, today: dayOf(rows, today), cash: account.brokerCashLive ?? account.brokerCash ?? null, days: past.days, since: past.since || now, points: past.points }
  }
  const base = account.startingBalance > 0 ? account.startingBalance : account.accountSize || 0
  const open = sum(rows, (r) => r.pnl)
  const value = base + sum(done, (t) => t.pnl) + open
  const today = sum(rows, (r) => r.day) + realized
  const days = new Map()
  for (const t of done) if (t.closed < ctx.today) days.set(t.day, add(days.get(t.day), t.pnl))
  // (a coin sold in this session whose own day has ended is no part of "Today" any more, but this is the day it was sold on)
  days.set(now, add(days.get(now), today + sum(closedToday.filter(coinIsPast), (t) => t.pnl)))
  return { account, broker, rows, done, closedToday, value, today: dayOf(rows, today), cash: value - sum(rows, (r) => r.value == null ? r.cost * r.dir : r.value * r.dir), days, since: null, points: null }
}

// ── all of them ─────────────────────────────────────────────────────────────────────────────────────────────────
/** The value of the picked accounts, day by day, ending now. */
function curveOf(books, today) {
  const now = sessionOf(today)
  const dates = [...new Set(books.flatMap((b) => (b.points ? b.points.map((p) => p.date) : [...b.days.keys()])))].filter((d) => d < now).sort()
  const lines = books.map((b) => {
    if (b.points) {
      let i = -1
      return (d) => { while (i + 1 < b.points.length && b.points[i + 1].date <= d) i++; return b.points[Math.max(0, i)]?.value ?? b.value ?? 0 }
    }
    // what it was worth on a day: what it is worth now, less everything that came after
    const later = [...b.days].sort((x, y) => (x[0] < y[0] ? -1 : 1))
    let i = 0
    let v = (b.value ?? 0) - later.reduce((s, x) => s + x[1], 0)
    return (d) => { while (i < later.length && later[i][0] <= d) v += later[i++][1]; return v }
  })
  return [...dates.map((date) => ({ date, value: lines.reduce((s, f) => s + f(date), 0) })), { date: now, value: sum(books, (b) => b.value) }]
}

/** input: { accounts (the picked ones), positions, trades, options, prices, marks, perf: { [accountId]: … }, today, sessionClosed, lastClosedSessionET }
 *  ⛔ `today`: the session the prices show (hooks/useShownSession.js), never the calendar day. At a weekend that is Friday: with Saturday
 *  here, what was sold on Friday was in no day, and what was bought on Friday counted from Thursday's close. */
export function buildBook(input) {
  const books = input.accounts.map((a) => accountBook(a, input))
  const days = new Map()
  for (const b of books) for (const [d, v] of b.days) days.set(d, add(days.get(d), v))
  const value = sum(books, (b) => b.value)
  const rows = books.flatMap((b) => b.rows).map((r) => ({ ...r, weight: value > 0 && r.value != null ? r.value / value * 100 : null }))
  const names = new Map(input.accounts.map((a) => [a.id, a.name]))
  rows.forEach((r) => { r.account = names.get(r.accountId) || '' })
  return {
    books, rows, days, value, names,
    today: books.length && books.every((b) => b.today == null) ? null : sum(books, (b) => b.today),
    cash: sum(books, (b) => b.cash),
    done: books.flatMap((b) => b.done).sort((a, b) => (a.closed < b.closed ? 1 : a.closed > b.closed ? -1 : 0)),
    closedToday: books.flatMap((b) => b.closedToday),
    open: sum(rows, (r) => r.pnl),
    curve: curveOf(books, input.today),
    // the newest first day of the broker accounts: before it, their days are not known
    since: books.map((b) => b.since).filter(Boolean).sort().at(-1) || null,
    typed: books.some((b) => !b.broker), linked: books.some((b) => b.broker),
  }
}

/** What a period made: { v, pct, since }, `v` null while nobody knows what today did. `since` is set when a broker account's history starts inside the period. */
export function periodOf(book, key, today) {
  const from = periodStart(key, today)
  let v = key === 'day' ? book.today : 0
  if (key !== 'day') for (const [d, x] of book.days) if (d >= from) v += x
  const start = book.value - v
  return { v, pct: v != null && start > 0 ? v / start * 100 : null, since: key !== 'day' && book.since && book.since > addDays(from, 4) ? book.since : null }
}

/** One month as weeks of five days, each { day, n, inMonth, v } (v null: nothing known for that day), with the week's sum. */
export function monthWeeks(days, month, today) {
  const now = sessionOf(today)
  const out = []
  for (let mon = mondayOf(`${month}-01`); mon.slice(0, 7) <= month; mon = addDays(mon, 7)) {
    const cells = Array.from({ length: 5 }, (_, i) => {
      const day = addDays(mon, i), inMonth = day.slice(0, 7) === month
      return { day, n: Number(day.slice(8)), inMonth, v: inMonth && day <= now && days.has(day) ? days.get(day) : null }
    })
    if (cells.some((c) => c.inMonth)) out.push({ cells, v: cells.some((c) => c.v != null) ? sum(cells, (c) => c.v) : null })
  }
  return out
}

/** What is worth knowing about a row: [{ tone: 'red' | 'gold' | '', label, words }]. `earn`: days to its earnings, or null. */
export function flagsOf(r, earn = null, { hidePct = false } = {}) {
  const out = []
  if (earn != null && earn >= 0 && earn <= 7) out.push({ tone: 'gold', label: earn ? `Earnings ${earn}d` : 'Earnings today', words: earn ? `${r.sym} reports earnings in ${earn} day${earn === 1 ? '' : 's'}` : `${r.sym} reports earnings today` })
  if (r.kind === 'share') {
    if (r.stop == null) out.push({ tone: 'red', label: 'No stop', words: `${r.sym} has no stop set` })
    else if (r.sdist != null && r.sdist <= 0) out.push({ tone: 'red', label: 'Past stop', words: `${r.sym} is past its stop` })
    else if (r.sdist != null && r.sdist < 2) out.push({ tone: 'red', label: 'Near stop', words: `${r.sym} is ${r.sdist.toFixed(1)}% from its stop` })
  }
  if (r.weight > 20) out.push({ tone: '', label: 'Large', words: `${r.sym} is ${hidePct ? 'a large part' : `${Math.round(r.weight)}%`} of your account` })
  return out
}

// ── columns ─────────────────────────────────────────────────────────────────────────────────────────────────────
// w: width at normal text; left: text; tone: colored by its sign; total: adds up; kind: how it is written (PortfolioViews.jsx)
export const COLUMNS = {
  side: { label: 'Side', w: 50, left: true, get: (r) => r.side, kind: 'text' },
  pct: { label: 'P&L %', w: 68, tone: true, get: (r) => r.pct, kind: 'pct' },
  avg: { label: 'Avg cost', w: 62, get: (r) => r.avg, kind: 'price' },
  last: { label: 'Last', w: 58, get: (r) => r.px, kind: 'price' },
  chg: { label: '% Chg', w: 66, tone: true, get: (r) => r.chg, kind: 'move' },
  qty: { label: 'Qty', w: 44, get: (r) => r.qty, kind: 'qty' },
  value: { label: 'Value', w: 64, total: true, get: (r) => r.value, kind: 'usd0' },
  pnl: { label: 'P&L $', w: 80, tone: true, total: true, get: (r) => r.pnl, kind: 'usdSigned' },
  day: { label: 'Today $', w: 78, tone: true, total: true, get: (r) => r.day, kind: 'usdSigned' },
  weight: { label: '% of acct', w: 72, total: true, get: (r) => r.weight, kind: 'pct1' },
  stop: { label: 'Stop', w: 66, get: (r) => r.stop, kind: 'price' },
  sdist: { label: 'To stop', w: 66, get: (r) => r.sdist, kind: 'dist' },
  r: { label: 'R multiple', w: 78, tone: true, get: (r) => r.r, kind: 'r' },
  risk: { label: 'At risk', w: 78, total: true, get: (r) => r.risk, kind: 'usd' },
  held: { label: 'Days held', w: 72, get: (r) => r.held, kind: 'int' },
  earn: { label: 'Earnings', w: 70, get: (r) => r.earn, kind: 'days' },
  theme: { label: 'Theme', w: 124, left: true, get: (r) => r.theme, kind: 'text' },
  rs: { label: 'RS', w: 44, get: (r) => r.rs, kind: 'int' },
  setup: { label: 'Setup', w: 126, left: true, get: (r) => r.setup, kind: 'text' },
  acct: { label: 'Account', w: 96, left: true, get: (r) => r.account, kind: 'text' },
  notes: { label: 'Notes', w: 170, left: true, get: (r) => r.notes, kind: 'text' },
}
/** The Positions columns as the shared list picture wants them (share/widgetPicture.js). */
const DOLLARS = new Set(['usd', 'usd0', 'usdSigned', 'qty']), PERCENTS = new Set(['pct', 'pct1'])
/** The columns a picture shows: one whose every figure is hidden says nothing. */
export const shownCols = (view, { hideUsd, hidePct }) => view.cols.filter((c) => !(hideUsd && DOLLARS.has(COLUMNS[c].kind)) && !(hidePct && PERCENTS.has(COLUMNS[c].kind)))
export const pictureColumns = (view, f) => [['sym', 'Symbol', 'sym'], ...shownCols(view, f).map((c) => [c, COLUMNS[c].label, COLUMNS[c].left ? 'text' : 'num'])]
  .map(([key, label, kind], index) => ({ key, index, label, kind, sort: view.sort.key !== key ? null : view.sort.dir }))
export const DEFAULT_COLUMNS = ['side', 'pct', 'avg', 'last', 'qty', 'value', 'pnl', 'day']
export const TABS = [['overview', 'Overview'], ['positions', 'Positions'], ['calendar', 'Calendar'], ['activity', 'Activity'], ['risk', 'Risk']]
export const GROUPS = { none: 'None', side: 'Long / short', acct: 'Account', theme: 'Theme', setup: 'Setup' }
const GROUP_OF = { side: (r) => r.side, acct: (r) => r.account || 'No account', theme: (r) => r.theme || 'No theme', setup: (r) => r.setup || 'No setup' }

/** Rows with nothing in the sorted column stay last, either way round. */
export function sortRows(rows, sort) {
  const { key } = sort
  const get = key === 'sym' ? (r) => r.name : COLUMNS[key]?.get
  if (!get) return rows
  return sortGrid(rows, sort, { valueOf: (_, r) => get(r), isNumeric: () => rows.some((r) => typeof get(r) === 'number') })
}
export function groupRows(rows, by) {
  if (!GROUP_OF[by]) return [{ name: null, rows }]
  const m = new Map()
  for (const r of rows) { const k = GROUP_OF[by](r); m.set(k, [...(m.get(k) || []), r]) }
  return [...m].map(([name, list]) => ({ name, rows: list }))
}
/** A position after buying more of it (or shorting more): { shares, entryPrice }, the entry being the new average. */
export function addedTo(p, shares, price) {
  const [q, x] = [Number(shares), Number(price)]
  if (!(q > 0) || !(x > 0)) return null
  const all = p.shares + q
  return { shares: all, entryPrice: Number(((p.shares * p.entryPrice + q * x) / all).toFixed(4)) }
}
/** What to save for it. A first stop that the new average leaves in profit is where the stop is now, not a first stop any more. */
export function addPatch(p, next) {
  if (!stopInProfit(p.side, next.entryPrice, p.stopPrice)) return next
  return { ...next, stopPrice: 0, raiseToBreakeven: true, breakevenStop: activeStop(p) }
}
/** The figure under a column for several rows; null when that column does not add up. */
export function totalOf(key, rows) {
  if (key === 'pct') { const known = rows.filter((r) => r.pnl != null); const cost = sum(known, (r) => r.cost); return cost ? sum(known, (r) => r.pnl) / cost * 100 : null }
  const c = COLUMNS[key]
  return c?.total && rows.some((r) => c.get(r) != null) ? sum(rows, c.get) : null
}

/** The widget's own choices, with anything missing or no longer known put right. */
export function viewOf(saved) {
  const v = saved && typeof saved === 'object' ? saved : {}
  const known = (list) => (Array.isArray(list) ? [...new Set(list.filter((k) => COLUMNS[k]))] : null)
  const off = (Array.isArray(v.tabsOff) ? v.tabsOff : []).filter((k) => TABS.some((t) => t[0] === k))
  const tabsOff = off.length < TABS.length ? off : []
  const shown = TABS.filter(([k]) => !tabsOff.includes(k))
  const cols = known(v.cols) || DEFAULT_COLUMNS
  const sort = v.sort && (v.sort.key === 'sym' || cols.includes(v.sort.key)) ? { key: v.sort.key, dir: v.sort.dir === 'asc' || v.sort.dir === 1 ? 'asc' : 'desc' } : cols.includes('pct') ? { key: 'pct', dir: 'desc' } : { key: 'sym', dir: 'asc' }
  return {
    tab: shown.some(([k]) => k === v.tab) ? v.tab : shown[0][0], tabsOff, cols, sort,
    accounts: Array.isArray(v.accounts) && v.accounts.length ? v.accounts : null,        // null: all of them, new ones too
    unit: v.unit === 'pct' ? 'pct' : 'usd', range: ['1W', '1M', '3M', 'YTD', 'ALL'].includes(v.range) ? v.range : 'YTD',
    side: ['Long', 'Short'].includes(v.side) ? v.side : 'all', group: GROUPS[v.group] ? v.group : 'none', act: ['opened', 'closed'].includes(v.act) ? v.act : 'all',
    hideUsd: v.hideUsd === true, hidePct: v.hidePct === true, shareUsd: v.shareUsd === true, logos: v.logos !== false, tight: v.tight === true,
  }
}
const PLACEHOLDER = 100_000
/** Still on the balance every new account is given, which nobody chose. */
export const onPlaceholder = (a) => !isBrokerAccount(a) && a.startingBalance === PLACEHOLDER && a.accountSizeIsDefault === true
/** The accounts worth showing: the "Default" one every member is given counts only once something is in it, or while it is the only one. */
export function realAccounts(accounts, ...lists) {
  const used = accounts.filter((a) => !onPlaceholder(a) || lists.some((l) => l.some((x) => x.accountId === a.id)))
  return used.length ? used : accounts
}
/** The picked accounts that still exist; every account when none of them does. */
export const pickedAccounts = (accounts, ids) => { const some = ids ? accounts.filter((a) => ids.includes(a.id)) : accounts; return some.length ? some : accounts }
