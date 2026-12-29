// The reminders over the open positions (NudgesBanner) and in "What stands out" (CoachStrip): one set of words, and one
// memory of what was put off for an hour, so that putting one off in one place puts it off in the other.

const HOUR = 60 * 60 * 1000
const KEY = 'uct.j2.nudges.dismissed.'

/** What was put off on this account: `{ loss: until, win: until, stale: until }`, in milliseconds. */
export function readSnoozed(accountId) {
  if (!accountId) return {}
  try {
    return JSON.parse(localStorage.getItem(KEY + accountId)) || {}
  } catch {
    return {}
  }
}

/** Puts one off for an hour; returns the new memory. */
export function snooze(accountId, key, snoozed = {}) {
  const next = { ...snoozed, [key]: Date.now() + HOUR }
  try {
    if (accountId) localStorage.setItem(KEY + accountId, JSON.stringify(next))
  } catch { /* storage is full or blocked: it is put off until the page is opened again */ }
  return next
}

/**
 * What there is to say, most urgent first, as `{ key, sev, icon, message, snoozeName }`.
 * @param {Object|null} state  useJ2Nudges, or the copy in the coach overview
 */
export function nudgeItems(state, snoozed = {}) {
  if (!state) return []
  const { lossStreakCount: losses = 0, winStreakCount: wins = 0, staleCount: stale = 0, thresholds } = state
  const T = thresholds || { loss: 3, win: 5, staleDays: 30 }
  const now = Date.now()
  return [
    losses >= T.loss && {
      key: 'loss', sev: 'danger', icon: 'noEntry', snoozeName: 'Snooze loss-streak nudge',
      message: `${losses} losses in a row today. Take a break before the next trade.`,
    },
    wins >= T.win && {
      key: 'win', sev: 'success', icon: 'star-fill', snoozeName: 'Snooze win-streak nudge',
      message: `${wins} wins in a row. Keep your size where it is.`,
    },
    stale > 0 && {
      key: 'stale', sev: 'warning', icon: 'clock', snoozeName: 'Snooze stale-positions nudge',
      message: `${stale} ${stale === 1 ? 'position' : 'positions'} held over ${T.staleDays} days without a note.`,
    },
  ].filter((n) => n && !(snoozed[n.key] > now))
}

/** The trades and positions that came from a broker and have no setup yet. */
export const reviewWords = (n) => `${n} ${n === 1 ? 'trade' : 'trades'} from your broker ${n === 1 ? 'has' : 'have'} no setup yet.`
