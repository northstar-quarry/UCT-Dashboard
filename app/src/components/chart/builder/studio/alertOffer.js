// app/src/components/chart/builder/studio/alertOffer.js
//
// AN ALERT ASKED FOR IN THE CONVERSATION IS ONE PRESS AWAY (2027-01-02). "Make an alert for this one" on a program that already
// draws the mark was answered "nothing needs to change", with the steps to do it by hand. The reply now carries one button: the
// program is saved and added as "Add to chart" does it, and the chart's own alert form opens on the signal that was named.
//
// ⛔ THE FORM IS OPENED, NEVER SENT. What the alert watches, when it fires and where it goes are the member's to confirm there.
import { outputNamer } from '../authoring/readback'
import { plainText } from './plainWords'

const ASKED = /\b(?:alerts?|alarms?|notify|notifications?|ping me|text me|let me know when|tell me when)\b/i
const NOT_ASKED = /\b(?:no|without|remove|delete|drop|stop|turn off|kill|don.?t (?:want|need|add))\b[^.!?]{0,24}\b(?:alerts?|alarms?|notifications?)\b/i

/** Do these words ask for an alert (and not for one to go away)? */
export const alertAsked = (words) => ASKED.test(String(words || '')) && !NOT_ASKED.test(String(words || ''))

const wordsOf = (text) => String(text || '').toLowerCase().match(/[a-z0-9]{2,}/g) || []

/**
 * The signal of a build (a JavaScript program, or since 2027-01-02 a formula) an alert was asked for: the one mark it draws, or the one whose name the member's words
 * or else the reply's single out. Null for a program with no marks, or when nothing says which of several is meant.
 * @returns {{plotKey: string, name: string}|null}
 */
export function alertSignal(def, words, reply = '') {
  if (!def || !def.compute || !['script', 'ast'].includes(def.compute.kind)) return null
  const nameOf = outputNamer(def)
  const marks = (Array.isArray(def.plots) ? def.plots : [])
    .filter((p) => p && typeof p.key === 'string' && !p.hidden && p.style === 'markers' && p.marker)
    .map((p) => ({ plotKey: p.key, name: plainText(nameOf(p.key)) }))
  if (marks.length < 2) return marks[0] || null
  const common = new Set(wordsOf(marks[0].name).filter((w) => marks.every((m) => wordsOf(m.name).includes(w))))
  for (const text of [words, reply]) {
    const said = new Set(wordsOf(text))
    const scored = marks.map((m) => ({ m, n: wordsOf(m.name).filter((w) => !common.has(w) && said.has(w)).length })).sort((a, b) => b.n - a.n)
    if (scored[0].n > scored[1].n) return scored[0].m
  }
  return null
}

/** The button under a reply: `{label, plotKey}`, or null when no alert was asked for or there is nothing to watch. `editing`: a saved
 *  indicator is open, so the press saves its changes. A formula with no mark is watched by its line (the form asks for the level). */
export function alertOffer(def, words, reply, { editing = false } = {}) {
  if (!alertAsked(words) || !def || !def.compute) return null
  const first = editing ? 'Save changes' : 'Add to chart'
  const one = alertSignal(def, words, reply)
  if (one) return { label: `${first} and set an alert on ${one.name}`, plotKey: one.plotKey }
  const drawn = (def.plots || []).filter((p) => p && !p.hidden)
  const any = def.compute.kind === 'ast' ? drawn.length > 0 : def.compute.kind === 'script' && drawn.some((p) => p.style === 'markers' && p.marker)
  return any ? { label: `${first} and set an alert`, plotKey: null } : null
}
