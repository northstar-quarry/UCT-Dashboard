// app/src/components/chart/builder/studio/dockText.js
//
// ⭐⭐ (2026-12-12) WHAT THE MEMBER READS OF AN ANSWER, IN ONE PLACE. The graders of the Create Indicator canary scored the
// reply the door SENT while the dock showed another text: a formula's reply cut at 400 characters, a refusal rewritten, our
// check's line inside the "Not included" list. `dockText` is the text of one transcript entry exactly as the dock draws it:
// `IndicatorStudio` renders from it, `dockText.test.js` compares it with what the door sent for every kind of turn, and the
// eval's digest reads it. ⛔ No React, no state: a pure function of the entry.
import { consolidatedNotes, friendlyRefusal, plainLines, plainText, splitDoesNot } from './plainWords'

/** The door's answer when a build did not fit the turn (`NO_ROOM_FOR_SCRIPT_REPLY`): a failed build like any other. */
const NOTHING_BUILT = /nothing changed\. Ask again\b/i

/** What the assistant said it built, split: the first sentence is the card's one-line meaning, the rest stays in the
 *  conversation (said once, never twice). */
export function saidParts(said) {
  const { lead, doesNot } = splitDoesNot(said)
  const first = (lead.match(/^.*?[.!?](?=\s|$)/) || [lead])[0]
  const meaning = first.replace(/^(?:I\s+)?Built (?:it|this)?\s*(?:on the price chart|in its own pane)?\s*:\s*/i, '').replace(/^./, (c) => c.toUpperCase())
  return { meaning, rest: lead.slice(first.length).trim(), doesNot }
}
/**
 * @param {object} t  a transcript entry of the assistant's side
 * @param {{current?: boolean, words?: string}} ctx  `current`: the build the card under it shows; `words`: the member's ask
 * @returns {{meaning: string, text: string[], notIncluded: string[], notes: string[], steps: object[], tone: string|null}}
 *   in the order the dock draws them: `text`, `notIncluded`, `notes`, `steps` (buttons), and `meaning` on the card below
 */
export function dockText(t, { current = false, words = '' } = {}) {
  const out = { meaning: '', text: [], notIncluded: [], notes: [], steps: [], tone: null }
  if (!t) return out
  if (t.kind === 'refusal' || t.kind === 'unsupported' || t.kind === 'stopped') {
    const r = friendlyRefusal({ gate: t.gate, reason: t.reason || '', lines: t.lines, words, kind: t.kind })
    return { ...out, tone: r.tone, text: [r.text], steps: r.steps,
      notes: t.kind === 'unsupported' ? consolidatedNotes(t.lines && t.lines[0], (t.lines || []).slice(1), { gate: t.gate }) : [] }
  }
  if (t.kind === 'question') return { ...out, text: plainLines([t.reply || '', ...((t.questions || []).map((q) => q.text))]) }
  if (t.kind === 'script' || t.kind === 'script-js') {
    const { lead, doesNot } = splitDoesNot(t.said || '')
    const runs = !!((t.kind === 'script' ? t.script : t.jsScript) || {}).runs
    const line = plainText((t.lines || [])[0] || '')
    return { ...out, text: lead ? [lead] : [], notIncluded: doesNot, notes: t.kind === 'script' || !runs ? [line].filter(Boolean) : [] }
  }
  if (t.kind === 'answer') {
    const { lead, doesNot } = splitDoesNot((t.lines || []).join(' '))
    return { ...out, text: lead ? [lead] : [], notIncluded: doesNot, steps: t.offer ? [{ label: plainText(t.offer.label) }] : (words && NOTHING_BUILT.test(lead) ? [{ label: 'Try again', message: words }] : []) }
  }
  if (t.kind === 'created' || t.kind === 'patched') {
    const said = typeof t.said === 'string' ? t.said : ''
    const { lead, doesNot } = splitDoesNot(said)
    const { meaning, rest } = saidParts(said)
    const shown = current ? rest : lead
    const own = lead || plainText((t.lines || [])[0] || 'Updated your indicator.')
    return { ...out, meaning: current ? meaning : '', text: shown ? [shown] : (!current || !said) ? [own] : [], notIncluded: current ? doesNot : [] }
  }
  // undo, offer settled, saved, flip, opened: the pipeline's own short lines
  return { ...out, text: plainLines(t.lines).slice(0, 3) }
}

/** The same as one block of text, for a reader that has no dock: the card's meaning first, as the eye meets it. */
export function dockPlain(t, ctx) {
  const d = dockText(t, ctx)
  return [d.meaning, ...d.text, d.notIncluded.length ? `Not included: ${d.notIncluded.join('; ')}.` : '', ...d.notes,
    d.steps.length ? `[Buttons: ${d.steps.map((s) => s.label).join(' | ')}]` : ''].filter(Boolean).join('\n')
}
