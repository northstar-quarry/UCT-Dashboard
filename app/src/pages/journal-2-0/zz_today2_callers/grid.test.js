// The server's "session shown" against the page's, every hour (and the minute before it) of seven years; and sessionOf with odd input.
import fs from 'node:fs'
import path from 'node:path'
import { expect, it } from 'vitest'
import { shownSessionET, expectedLatestDailySessionET } from '../../../utils/marketSession'
import * as all from '../../../lib/journal-2-0'
import * as calc from '../../../lib/journal-2-0/calculations.js'
import * as format from '../../../lib/journal-2-0/format.js'
import * as back from '../../../lib/journal-2-0/researchReturnContext.js'
import { isTradingDay } from '../../../lib/marketClock/sessionCalendar.js'

it('the same session at every hour', () => {
  const { n, runs } = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'src/pages/journal-2-0/zz_today2_callers/grid.json'), 'utf8'))
  let i = -1, seen = 0
  const wrong = []
  for (let t = Date.UTC(2024, 0, 1) / 1000; t < Date.UTC(2031, 0, 1) / 1000; t += 3600) {
    for (const s of [t, t + 59 * 60]) {
      while (i + 1 < runs.length && runs[i + 1][0] <= s) i += 1
      const page = shownSessionET(s * 1000)
      seen += 1
      if (page !== runs[i][1]) wrong.push([new Date(s * 1000).toISOString(), 'page', page, 'server', runs[i][1]])
    }
  }
  console.log(`\ncompared ${seen} of ${n} moments, ${runs.length} turns; different: ${wrong.length}\n${wrong.slice(0, 12).map((w) => w.join(' ')).join('\n')}`)
  expect(seen).toBe(n)
  expect(wrong.length).toBe(0)
})

it('sessionOf with odd input', () => {
  const tries = [null, undefined, '', 0, 20261219, new Date('2026-12-19T12:00:00Z'), '2026-12-19', '2026-12-19T12:00:00Z', '2026-12-19 12:00', '2026-2-3', '2026-02-31', '2026-13-45', '2027-01-01',
    '2028-12-31', '2029-01-01', '2029-12-25', '2099-12-25', '1999-12-25', '0001-01-01', '0000-01-01', '9999-12-31']
  const out = tries.map((x) => { try { return `${String(x instanceof Date ? 'Date object' : JSON.stringify(x))} -> ${JSON.stringify(calc.sessionOf(x))}` } catch (e) { return `${String(x)} THROWS ${e.message}` } })
  console.log(`\n${out.join('\n')}`)
  // what the rules answer when the broker's session day, the session or the close moment is odd
  const snap = { price: 102, day_close: 102, prev_close: 95, change_pct: 7.37, market_closed: true, session_close_at: 1797627600 }
  const rows = []
  for (const session of [undefined, null, '', '2026-12-21', '2026-12-18', '2026-12-21T10:00:00Z', 'garbage']) {
    for (const prev of [undefined, null, '', '2026-12-17', '2026-12-17T21:00:00Z', 'garbage']) {
      const p = { entryDate: '2026-12-01', entryPrice: 80, brokerPricePrev: 94.9, brokerPrevSession: prev }
      try { rows.push(`session ${JSON.stringify(session)} prior ${JSON.stringify(prev)}: from ${calc.todayReferenceFor(p, snap, session, true)} (feed ${calc.todayReferenceFor(p, snap, session, false)}) pct ${calc.dayPctFor(snap, session)?.toFixed(2)}`) } catch (e) { rows.push(`session ${session} prior ${prev}: THROWS ${e.message}`) }
    }
  }
  for (const sca of [null, undefined, 0, NaN, '1797627600', 1797627600000]) {
    try { rows.push(`session_close_at ${JSON.stringify(sca)}: from ${calc.todayReferenceFor({ entryDate: '2026-12-01' }, { ...snap, session_close_at: sca }, '2026-12-21', false)}`) } catch (e) { rows.push(`session_close_at ${sca}: THROWS ${e.message}`) }
  }
  console.log(`\n${rows.join('\n')}`)
  const missing = Object.keys(calc).filter((k) => !(k in all))
  const twice = Object.keys(calc).filter((k) => k in format || k in back)
  console.log(`\nexports of calculations.js not reachable through the index: ${missing.join(', ') || 'none'}; same name in two files: ${twice.join(', ') || 'none'}`)
})

it('cost of the new rule', () => {
  const t0 = performance.now()
  for (let i = 0; i < 20_000; i++) calc.todayReferenceFor({ entryDate: '2026-12-01', brokerPricePrev: 1, brokerPrevSession: '2026-12-17' }, { price: 102, day_close: 102, prev_close: 95, market_closed: true, session_close_at: 1797627600 }, '2026-12-21', true)
  const t1 = performance.now()
  for (let i = 0; i < 20_000; i++) shownSessionET(1797627600000 + i * 60000)
  const t2 = performance.now()
  console.log(`\none reference: ${((t1 - t0) / 20_000 * 1000).toFixed(1)} microseconds; shownSessionET: ${((t2 - t1) / 20_000 * 1000).toFixed(1)}; trading day today ${isTradingDay('2026-12-21')}; expected ${expectedLatestDailySessionET(Date.parse('2026-12-21T12:00:00Z'))}`)
})
