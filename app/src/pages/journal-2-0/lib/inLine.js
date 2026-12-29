/**
 * Saves of one thing, one after the other. Sent side by side, two quick changes can reach the server in either order, and the one that
 * was made first can be the one that stays. `line(key, job)` runs `job` at once, or when something is in line for `key` already, as soon
 * as that has ended, however it ended. It answers what the job answers; the job returns a promise.
 *
 * ⛔ What waits is only in this tab, while the page shows it as done. So nothing waits for long: an answer that does not come holds the
 * next one up for LONGEST, and when the page is left (the tab closed, a phone going to another app) all that still waits starts at once.
 */
export const LONGEST = 8000

const waiting = new Set()      // what starts each job that waits, in the order they came
const startAll = () => { for (const start of [...waiting]) start() }
const onHide = () => { if (document.visibilityState === 'hidden') startAll() }
// On `window`, which hears it after the document: a page that puts its last words in line there has done so by then.
if (typeof window !== 'undefined') {
  window.addEventListener('visibilitychange', onHide)
  window.addEventListener('pagehide', startAll)
}

const afterThat = (before) => new Promise((start) => {
  const go = () => { waiting.delete(go); clearTimeout(late); start() }
  const late = setTimeout(go, LONGEST)
  waiting.add(go)
  before.then(go, go)
})

export function createLine() {
  const last = new Map()
  return (key, job) => {
    const mine = last.has(key) ? afterThat(last.get(key)).then(job) : job()
    last.set(key, mine)
    const leave = () => { if (last.get(key) === mine) last.delete(key) }
    mine.then(leave, leave)
    return mine
  }
}
