// When to expect an answer, said once (2026-12-26). The panel says it under Send and on the receipt, in the sentence
// the Support page uses (lib/supportWords.js promiseUnderSend), from the same measured figure: the typical first
// reply over the last 30 days.
//
// ⛔ NEVER A REQUEST AT APP START. The figure is asked for when a panel first opens, and at most once for as long
// as this page is loaded: it is kept here, and every panel after the first reads it from here.
// ⛔ NO FIGURE IS THE STANDING PROMISE. A request that fails, an answer without a figure, a server from before the
// figure existed: all of them leave null here, and null reads "We reply within one business day". The panel never
// waits for the answer and never says it could not get one.
import { useEffect, useSyncExternalStore } from 'react'

/** The route pages/Support.jsx reads too: { median_minutes, sample } for everyone (it is not about one member). */
export const REPLY_TIME_URL = '/api/auth/support/response-time'

let figure = null          // { median_minutes, sample }, or null: the standing promise
let asked = null           // the one request
const readers = new Set()

const measured = (d) => !!d && typeof d === 'object' && typeof d.median_minutes === 'number' && typeof d.sample === 'number'
  && Number.isFinite(d.median_minutes) && Number.isFinite(d.sample)

/** The figure as it stands now: what lib/supportWords.js replyPromise takes. */
export const replyTime = () => figure

/** Asks for the figure, once. Resolves the figure or null; it never throws and never asks twice. */
export function askReplyTime() {
  if (asked) return asked
  asked = Promise.resolve()
    .then(() => fetch(REPLY_TIME_URL))
    .then((r) => (r && r.ok ? r.json() : null))
    .then((d) => {
      if (!measured(d)) return null
      figure = { median_minutes: d.median_minutes, sample: d.sample }
      for (const fn of [...readers]) fn()
      return figure
    })
    // no answer, or one that is not a figure: the standing promise stands
    .then((v) => v, () => figure)
  return asked
}

const subscribe = (fn) => {
  readers.add(fn)
  return () => { readers.delete(fn) }
}

/** The figure for a panel that is open: asks for it the first time one opens, and follows it when it arrives. */
export function useReplyTime() {
  useEffect(() => { askReplyTime() }, [])
  return useSyncExternalStore(subscribe, replyTime, replyTime)
}

/** For tests: as if the page had just loaded. */
export function resetReplyTime() {
  figure = null
  asked = null
  for (const fn of [...readers]) fn()
}

/** For tests whose stand-in server knows one request only: the answer is in already (null: the standing promise),
 *  so no panel asks. */
export function setReplyTime(known = null) {
  figure = measured(known) ? { median_minutes: known.median_minutes, sample: known.sample } : null
  asked = Promise.resolve(figure)
  for (const fn of [...readers]) fn()
}
