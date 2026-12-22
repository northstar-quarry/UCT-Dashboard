// app/src/components/chart/builder/studio/dockKeys.js
//
// THE STUDIO FROM THE KEYBOARD AND FOR A SCREEN READER (member-experience audit 2026-12-21). Three small rules, kept
// out of the component so each is tested as a table:
//   1. `escapeLeaves`      when Escape closes the dock (it had no Escape at all: only its popovers did);
//   2. `replyAnnouncement` the one sentence read out when the UCT Agent answers (the whole conversation list was a
//                          live region, so a member's own words, the card's counts and every late change in an old
//                          reply were read out as well);
//   3. `returnFocusTo`     where focus goes when the dock closes: back to what opened it.

const FIELD_TAGS = new Set(['INPUT', 'TEXTAREA', 'SELECT'])

/**
 * Does this Escape close the dock?
 * ⛔ NEVER WITH WORDS IN A BOX. Closing keeps the conversation as a draft, but not a message that was typed and not
 * sent: an Escape that threw that away would cost the member a sentence for one stray key. A box with words in it
 * keeps them and the dock stays.
 * ⛔ NEVER A KEY SOMETHING INSIDE ALREADY TOOK (`defaultPrevented`): a popover, the history, a menu.
 * @param {{key?: string, defaultPrevented?: boolean, isComposing?: boolean, target?: object}} e
 */
export function escapeLeaves(e) {
  if (!e || e.key !== 'Escape' || e.defaultPrevented || e.isComposing) return false
  const el = e.target
  if (!el || !FIELD_TAGS.has(el.tagName)) return !(el && el.isContentEditable)
  if (el.tagName === 'SELECT') return false              // the browser's own Escape closes its list
  if (el.type === 'checkbox' || el.type === 'radio' || el.type === 'file') return true
  return String(el.value || '').trim() === ''
}

/**
 * What a screen reader is told when the newest reply arrives, from the words the dock shows (`dockText`): the reply's
 * visible text, then how many buttons answer it. One reply, the newest, and nothing while a turn is running.
 * @param {{meaning?: string, text?: string[], notes?: string[], steps?: object[], choices?: string[]}|null} shown  `dockText(newest)`
 * @param {{kind?: string, busy?: boolean}} [ctx]
 * @returns {string} '' when there is nothing to say
 */
export function replyAnnouncement(shown, { kind = '', busy = false } = {}) {
  if (busy || !shown) return ''
  const refused = kind === 'refusal' || kind === 'unsupported' || kind === 'stopped'
  // (the card's one-line meaning is the first thing the eye meets on a build, so it is said first)
  const said = [shown.meaning, ...(kind === 'question' ? (shown.text || []) : (shown.text || []).slice(0, 1)), ...(refused ? (shown.notes || []) : [])]
    .map((s) => String(s || '').trim()).filter(Boolean)
  if (!said.length) return ''
  const buttons = (shown.steps || []).length + (shown.choices || []).length
  const next = buttons === 1 ? ' One button follows.' : buttons > 1 ? ` ${buttons} choices follow.` : ''
  return `The UCT Agent: ${said.join(' ')}${next}`
}

/**
 * Give focus back to the control that opened the dock, when closing left it nowhere.
 * ⛔ ONLY WHEN FOCUS IS LOST (on the page body, or on something that is gone): a close that opened another window (the
 * script editor, the library, the alert form) has put focus there on purpose.
 * @param {object|null} opener  the element that had focus when the dock opened
 * @param {object} [doc]
 * @returns {boolean} true when the opener took focus
 */
export function returnFocusTo(opener, doc = typeof document !== 'undefined' ? document : null) {
  if (!opener || !doc || typeof opener.focus !== 'function' || opener.isConnected === false) return false
  const active = doc.activeElement
  if (active && active !== doc.body && active.isConnected !== false) return false
  opener.focus({ preventScroll: true })
  return true
}

/**
 * A rule chip's name for a screen reader. The gold dot on a chip means "the UCT Agent chose this for you, and it can
 * be read another way": that meaning was an `aria-label` on a bare span (which names nothing) and a hover tooltip, so
 * it reached neither a screen reader nor a finger. It is part of the button's own name.
 * @param {string} kind  'flip' (a choice made for the member), 'reading' (how the ask was read), 'setting' (a number)
 * @param {string} text  the chip's words
 * @param {string} [name] a setting's name
 */
export function chipName(kind, text, name = '') {
  const words = String(text || '').trim()
  if (kind === 'flip') return `Chosen for you: ${words}. Press to see the other choices.`
  if (kind === 'reading') return `How your words were read: ${words}. Press to see the other ways to read them.`
  const label = String(name || '').trim()
  return `${label && label !== words ? `${label}: ` : ''}${words}. Press to change it.`
}
