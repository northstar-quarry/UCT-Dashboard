// The Journal settings window's choices: what each one is called, what it can be, and what it is when the
// member has not chosen. They live in the boards' own `settings` bag (boardModel.setSetting), beside the
// filter bar's, so they are saved, undone and carried between devices the same way. Only settings that
// change something are here: a switch that does nothing is worse than no switch.
// The board's look (gaps, headers, rows, corners, borders, shadows, themes) is the Charts board's own look system
// (journalLook.js). Here only WHERE it comes from: the Charts board's look, or a Journal look of its own.
// ⚰️ "Spacing" (roomy / compact) and "Widget style" (cards / outlined) were the Journal's own two look settings until
// 2026-12-19; the Charts look's Space between widgets, Borders and Shadows replace them. A stored value is ignored.
export const LOOK_FROM_OPTIONS = Object.freeze([['charts', 'Same as my Charts board'], ['own', 'This Journal\'s own']])
// ⚰️ "Up and down colors" (`palette`) was the Journal's own until 2026-12-28; it is the app's now (Settings, Appearance:
// `updown_colors`), and the Journal's window sets that one. A stored 'blue' is still honoured (journalLook.pairFor).
export const OPEN_ON = Object.freeze([['last', 'The board I was on'], ['first', 'My first board'], ['session', 'The board for the time of day']])
// What a board can be for (boardModel.SESSIONS), as the member reads it.
export const SESSION_NAMES = Object.freeze([['premarket', 'Before the open'], ['market', 'During the session'], ['postclose', 'After the close']])
// key in the bag -> [allowed values, default]
const CHOICES = Object.freeze({
  lookFrom: [LOOK_FROM_OPTIONS.map(o => o[0]), 'charts'],
  openOn: [OPEN_ON.map(o => o[0]), 'last'],
})
// What stands on the Look tab, for its "Restore UCT defaults". (Until 2026-12-31 `openOn`, a choice of the Boards tab, went with them.)
export const LOOK_KEYS = Object.freeze(['lookFrom', 'palette', 'noDrill'])

/** The look the page draws with. Anything stored that is not a known value reads as the default. */
export function lookOf(settings) {
  const bag = settings && typeof settings === 'object' ? settings : {}
  const out = {}
  for (const [key, [allowed, fallback]] of Object.entries(CHOICES)) out[key] = allowed.includes(bag[key]) ? bag[key] : fallback
  out.drill = bag.noDrill !== true
  return out
}
/** What to store for a choice: nothing for the default (so "Restore" and a fresh member are the same thing). */
export function stored(key, value) {
  if (key === 'drill') return ['noDrill', value === false ? true : undefined]
  const c = CHOICES[key]
  return c && c[0].includes(value) && value !== c[1] ? [key, value] : [key, undefined]
}
/** Whether "Restore UCT defaults" would change something: the Journal has a look of its own, a number does nothing, or an old pair of colours is still on. */
export const isCustom = settings => { const look = lookOf(settings); return look.lookFrom === 'own' || !look.drill || settings?.palette === 'blue' }

