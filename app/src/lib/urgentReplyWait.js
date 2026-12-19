// app/src/lib/urgentReplyWait.js
//
// ⭐ (2026-12-19, perf/device-read-urgent) A MEMBER'S OWN DEVICE READ WAITING FOR ITS REPLY. The device store's worker answers a
// read in under 1 ms, but on typed switches the reply then sat ~100 ms (p90 ~265) in the page's task queue before its
// onmessage ran (client.opTimes `dl`, measured on the slow-PC rig, PR #5441), while the decided chart's hidden-layer draw
// waited on it. Work chunked with `scheduler.yield()` (historyLake/source nextTask: the bars store's rows built ahead, the
// history lake's decodes and joins) resumes AHEAD of every ordinary task, the worker's reply included, so a chain of such
// chunks keeps the reply out for as long as it runs. While an urgent read waits here, nextTask takes an ordinary task
// instead (a MessageChannel message: the order the queue already holds, the reply first). Nothing else changes: the same
// work, the same results, in the same order among themselves.
// The device client (data/deviceStore/client.js) counts its urgent reads in and out; a read that never answers is let go by
// its own timeout or the client's dispose. Never throws.

let waiting = 0

/** An urgent read was sent: its reply is now awaited. Returns its release (idempotent). */
export function urgentReplySent() {
  waiting++
  let open = true
  return () => { if (open) { open = false; waiting = Math.max(0, waiting - 1) } }
}

/** Is a member's own read waiting for its reply now? */
export function urgentReplyWaiting() { return waiting > 0 }
