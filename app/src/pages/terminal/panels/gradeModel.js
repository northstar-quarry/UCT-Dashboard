// GRADE's second half: the chart's own trade levels, checked one by one. Pure: Chart IQ's plan in, words out.
//
// Compass's verdict (grade_ticker) needs a CONFIRMED setup that carries an entry and a stop, and none does today, so it
// answers SKIP / no_setup for every stock. Chart IQ does work out a trigger, a stop, the price the setup fails at and the
// room overhead, from the stock's own bars. GRADE lists those beside the verdict and says which plain checks they pass.
//
// ⛔ It never changes the verdict, and it gives no letter grade, no odds and no target: Chart IQ sends none.
// ⛔ A check is listed only when the engine sent what it needs. Nothing missing is counted as a pass.
import { formatCurrency, formatPercent } from '../../../lib/presentation/presentationPrimitives'

export const EARNINGS_SOON_SESSIONS = 5

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v)
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null)
const money = (v) => formatCurrency(v, { decimals: Math.abs(v) >= 1 ? 2 : 4, grouping: true })
const pct = (v) => formatPercent(v, { decimals: 1 })

/** The three answers a check can give, always written as a word. */
export const CHECK_WORD = Object.freeze({ pass: 'Pass', caution: 'Careful', fail: 'Fail' })

/**
 * `{ live, checks: [{ key, state, text }], passed, total }` for one Chart IQ payload and Compass's regime band, or null
 * when the payload carries no plan.
 */
export function gradeChecks(payload, regime) {
  const plan = isObj(payload?.plan) ? payload.plan : null
  if (!plan) return null
  const checks = []
  const add = (key, state, text) => checks.push({ key, state, text })
  const live = plan.status === 'trigger' && isObj(plan.trigger) && num(plan.trigger.price) != null

  if (live) {
    const t = plan.trigger
    add('trigger', 'pass', `There is a buy trigger at ${money(t.price)}${t.state === 'fired' ? ', and it has already fired' : ''}.`)
  } else {
    add('trigger', 'fail', 'There is no buy trigger on this chart right now.')
  }

  const tight = live && Array.isArray(plan.stops) ? plan.stops.find((s) => isObj(s) && s.kind === 'tight' && num(s.price) != null) : null
  if (tight) {
    const far = num(tight.pct) != null ? `, ${pct(tight.pct)} below the trigger` : ''
    if (tight.over_atr) add('stop', 'fail', `The stop at ${money(tight.price)} is wide${far}: more than a normal day's move away.`)
    else add('stop', 'pass', `The stop at ${money(tight.price)} is tight${far}: within a normal day's move.`)
  } else if (live && plan.stop_note) {
    add('stop', 'fail', 'There is no sensible place for a stop, so it cannot be sized.')
  }

  if (tight) {
    const room = isObj(plan.room) ? plan.room : null
    if (!room) {
      if (plan.room_note) add('room', 'pass', 'No resistance is marked above the trigger.')
    } else if (num(room.vs_stop) != null && num(room.price) != null) {
      const x = `${(Math.round(room.vs_stop * 10) / 10).toFixed(1)} times the risk`
      if (room.vs_stop < 1) add('room', 'fail', `Resistance at ${money(room.price)} is close: the room to it is only ${x}.`)
      else if (room.vs_stop < 2) add('room', 'caution', `The room to resistance at ${money(room.price)} is ${x}.`)
      else add('room', 'pass', `The room to resistance at ${money(room.price)} is ${x}.`)
    }
  }

  const band = typeof regime === 'string' ? regime.trim().toUpperCase() : ''
  if (band === 'GREEN') add('market', 'pass', 'The market regime is GREEN.')
  else if (band === 'RED') add('market', 'fail', 'The market regime is RED.')
  else if (band === 'YELLOW' || band === 'ORANGE') add('market', 'caution', `The market regime is ${band}.`)

  const er = isObj(payload?.context?.earnings) ? num(payload.context.earnings.sessions) : null
  if (er != null) {
    if (er === 0) add('earnings', 'caution', 'Earnings are due today.')
    else if (er <= EARNINGS_SOON_SESSIONS) add('earnings', 'caution', `Earnings are ${er} trading ${er === 1 ? 'day' : 'days'} away.`)
    else add('earnings', 'pass', `Earnings are ${er} trading days away.`)
  }

  return { live, checks, passed: checks.filter((c) => c.state === 'pass').length, total: checks.length }
}

/** The verdict's sources as a member reads them. The server's list is written for Compass and names our own functions
 *  ("size_a_trade (regime-scaled, 2% cap)", on GRADE until 2026-12-24); one it does not know is shown as sent. */
export function sourceWords(s) {
  const t = String(s ?? '')
  const m = (re) => re.exec(t)
  let x
  if ((x = m(/^pattern engine: (.+) \(conf (\d+)\)$/))) return Number(x[2]) > 0 ? `Chart pattern: ${x[1]} (confidence ${x[2]} of 100)` : `Chart pattern: ${x[1]}`
  if ((x = m(/^playbook: (.+)$/))) return `Playbook: ${x[1]}`
  if ((x = m(/^regime classifier \((.+)\)$/))) return `Market regime: ${x[1]}`
  if (/^size_a_trade/.test(t)) return 'Position size: smaller in a weak market, at most 2% of the account at risk'
  if (/^team archive/.test(t)) return 'Team archive (it does not change the verdict)'
  return t
}
