// app/src/components/chart/engine/barDateKey.js
//
// ⭐ IN `engine/`, which every service that runs the engine watches whole (`railway.web.json`,
// `services/pine_runtime/railway.json`): a change here always redeploys them.
// ⛔ NO IMPORT HERE: `mtfProjection.js` is run by a bare `node` (tests/test_ast_daily_read.py), which cannot load the
// JSON calendar `indicators.js` reads.
const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/

/** ⭐⭐ (2026-12-12) THE ONE RULE FOR WHAT A DAILY, WEEKLY OR MONTHLY BAR'S DATE IS: its ISO date (`'YYYY-MM-DD'`, what every
 *  source but one serves), or, for a bar stamped at MIDNIGHT UTC exactly, that UTC date — how `api/index_bars.py` keys a
 *  cash index's daily, weekly and monthly bars. Null for any other `t` (an instant, read as itself) and on every intraday
 *  chart, where 00:00 UTC is a real 19:00 / 20:00 New York bar.
 *  ⚰️ SPX, NDX, VIX: the number passed as an INSTANT and was read in New York, the evening BEFORE, so on an index's own
 *  daily chart a Friday bar answered `dayofweek` Thursday, `year` turned a bar late and `hour` said 19 — in formulas, Pine
 *  scripts and the alerts on both — and a history reaching before 1990 blanked every date field (the number floor).
 *  ⭐⭐ (2026-12-23) AND THE DATE A `YYYYMMDD` INT SPELLS: how our store keys a daily, weekly or monthly bar, so what an
 *  alert and the nightly scan are handed. ⚰️ It was no date here, so every calendar read on those bars was blank and a
 *  comparison with it answered 0: a scan for `month >= 1` said no for every stock, "not a Friday" yes on Fridays.
 *  ⛔ It is never a midnight stamp too: a multiple of 86,400 ends in 00, and no day is 00.
 *  `ast/interpret.js::barDays` reads the same dates for a weekly or monthly read (rail: `dailyBarDate.test.js`). Python
 *  twin: `indicator_compute.bar_date_key`. */
export function barDateKey(t, tf) {
  if (tf !== 'D' && tf !== 'W' && tf !== 'M') return null
  if (typeof t === 'string') return ISO_DATE_RE.test(t) ? t : null
  if (typeof t !== 'number' || !Number.isInteger(t)) return null
  if (t >= 19000101 && t <= 99991231) {
    const day = new Date(Date.UTC(Math.floor(t / 10000), Math.floor(t / 100) % 100 - 1, t % 100)).toISOString().slice(0, 10)
    if (Number(day.replaceAll('-', '')) === t) return day
  }
  if (t % 86400 !== 0) return null
  const d = new Date(t * 1000)
  return Number.isFinite(d.getTime()) && d.getUTCFullYear() >= 1000 && d.getUTCFullYear() <= 9999 ? d.toISOString().slice(0, 10) : null
}
