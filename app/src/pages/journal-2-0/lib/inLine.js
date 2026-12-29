/**
 * Saves of one thing, one after the other. Sent side by side, two quick changes can reach the server in either order, and the one that
 * was made first can be the one that stays. `line(key, job)` runs `job` at once, or when something is in line for `key` already, as soon
 * as that has ended, however it ended. It answers what the job answers; the job returns a promise.
 */
export function createLine() {
  const last = new Map()
  return (key, job) => {
    const mine = last.has(key) ? last.get(key).then(job, job) : job()
    last.set(key, mine)
    const leave = () => { if (last.get(key) === mine) last.delete(key) }
    mine.then(leave, leave)
    return mine
  }
}
