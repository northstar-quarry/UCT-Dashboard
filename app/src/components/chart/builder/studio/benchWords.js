// app/src/components/chart/builder/studio/benchWords.js
//
// THE INDICATOR ON THE BENCH IS NEVER LOST WITHOUT BEING ASKED (member-experience audit 2026-12-21, item 22).
//
// One studio holds one indicator being built. With a formula build on the bench every new message changed that
// build: the only ways to a second indicator were to add the first and reopen, or the footer's Discard, which threw
// the draft away and closed the dock with no question. "Start a new indicator" was offered only when the working
// thing was a script. The choice is now put to the member, in words, before anything happens to the draft.
//
// This file holds the rules and the words; `BenchChoice.jsx` draws them and `IndicatorStudio.jsx` acts on the answer.

/** Asked when the member starts a new indicator while a draft is on the bench. */
export const ASK_NEW = 'new'
/** Asked when the member presses Discard with something built that is not saved. */
export const ASK_DISCARD = 'discard'

const quoted = (name) => (name ? `“${name}”` : 'This indicator')

/**
 * The question and its answers, in the order they are offered.
 * @param {'new'|'discard'} ask
 * @param {{name?: string, canAdd?: boolean, canSave?: boolean, needsTick?: boolean}} bench
 *   `canAdd`: it can be added to this chart now. `canSave`: it can be saved to My Indicators now.
 *   `needsTick`: it cannot be kept until the box on its card is ticked.
 * @returns {{question: string, note: string, options: {id: string, label: string, keeps: boolean}[]}}
 */
export function benchChoice(ask, { name = '', canAdd = false, canSave = false, needsTick = false } = {}) {
  const it = quoted(name)
  if (ask === ASK_DISCARD) {
    return {
      question: `Throw away ${name ? it : 'this indicator'}? It is not saved, so it cannot be brought back.`,
      note: '',
      options: [
        { id: 'keep', label: 'Keep it', keeps: true },
        { id: 'discard', label: 'Throw it away', keeps: false },
      ],
    }
  }
  const keepers = [
    ...(canAdd ? [{ id: 'add', label: 'Add this one to my chart, then start a new one', keeps: true }] : []),
    ...(!canAdd && canSave ? [{ id: 'save', label: 'Save this one to My Indicators, then start a new one', keeps: true }] : []),
  ]
  return {
    question: `${it} is still a draft: it is not on your chart and not saved. A new indicator takes its place here. What should happen to this one?`,
    note: !keepers.length && needsTick ? 'To keep this one, tick the box on its card first.' : '',
    options: [
      { id: 'keep', label: 'Keep working on this one', keeps: true },
      ...keepers,
      { id: 'discard', label: 'Throw this one away and start a new one', keeps: false },
    ],
  }
}

/** Said at the top of the fresh conversation: what became of the indicator that was on the bench. */
export function startedOverNote(how, { name = '', receipt = null } = {}) {
  const it = quoted(name)
  if (how === 'discard') return `${it} was thrown away. This is a new indicator.`
  const failed = receipt && Array.isArray(receipt.items) ? receipt.items.filter((i) => i && i.ok === false && i.text).map((i) => i.text) : []
  if (failed.length) return `${it} was saved to My Indicators. ${failed.join(' ')} This is a new indicator.`
  return how === 'add' ? `${it} is on your chart and saved to My Indicators. This is a new indicator.`
    : `${it} is saved to My Indicators. Add it to a chart from Indicators whenever you want it. This is a new indicator.`
}
