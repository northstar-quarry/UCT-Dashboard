// Test-only: the bars server in the first seconds after a bar closes, as measured on 2026-12-30. The rows of a minute land for every
// name together, `land` s after it ends, and no answer proves more than that; nor, for a name with no row of its own there, more than
// 30 s before its clock (api/services/bars_live_store proven_through_s). A name is its trades (quietMarket). Never imported by product code.
import { bucketStartUnix, etDateOf, etMinuteOfDay } from '../../../components/chart/barTime'
import { isHolidayISO } from '../../../utils/marketSession'
import { answerOf, rowsOf } from './quietMarket'

export const LAND_S = 5.5
const PROOF_LAG_S = 30

/** The server's answer for `sym` at `ms`. `past`: rows older than its trades; `over`: fields of the answer said otherwise. */
export function turnAnswer(sym, trades, tf, ms, { land = LAND_S, past = [], over = {} } = {}) {
  const at = Math.floor(ms / 1000)
  const landed = Math.floor((ms / 1000 - land) / 60) * 60
  let own = -Infinity
  for (const [t] of trades) if (t < landed) own = Math.max(own, Math.floor(t / 60) * 60 + 60)
  const proven = Math.min(landed, Math.max(own, at - PROOF_LAG_S))
  const roll = bucketStartUnix(at, tf === '60e' ? 60 : Number(tf), { grid: tf === '60e' ? 'clock' : 'session' })
  const a = answerOf(sym, trades, tf, at, { storeLag: at - landed, tail: proven >= roll ? 'verified' : 'unverified', over: { verified_through: proven, ...(proven >= roll ? null : { retry_after: 4 }), ...over } })
  return past.length ? { ...a, bars: [...past, ...a.bars] } : a
}

const _past = new Map()
/** `n` rows or more of the regular sessions before the day `iso`: enough for a whole view. */
export function pastRows(tf, iso, n = 700) {
  const k = `${tf}|${iso}|${n}`
  if (!_past.has(k)) {
    const step = Math.min(30, Number(tf)) * 60, days = []
    let count = 0
    for (let noon = Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10) - 1, 17) / 1000; count < n; noon -= 86400) {
      const day = etDateOf(noon), dow = new Date(`${day}T12:00:00Z`).getUTCDay()
      if (dow === 0 || dow === 6 || isHolidayISO(day)) continue
      const open = noon - (etMinuteOfDay(noon) - 570) * 60
      const trades = []
      for (let t = open; t < open + 390 * 60; t += step) trades.push([t, 20 + ((t / step) % 37) / 100])
      days.unshift(rowsOf(trades, tf))
      count += days[0].length
    }
    _past.set(k, days.flat())
  }
  return _past.get(k)
}
