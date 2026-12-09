// The Journal settings window's choices: what each one is called, what it can be, and what it is when the
// member has not chosen. They live in the boards' own `settings` bag (boardModel.setSetting), beside the
// filter bar's, so they are saved, undone and carried between devices the same way. Only settings that
// change something are here: a switch that does nothing is worse than no switch.
export const SPACING = Object.freeze([['roomy', 'Roomy'], ['compact', 'Compact']])
export const STYLES = Object.freeze([['cards', 'Cards'], ['outlined', 'Outlined']])
export const PALETTES = Object.freeze([['classic', 'Green and red'], ['blue', 'Blue and orange']])
export const OPEN_ON = Object.freeze([['last', 'The board I was on'], ['first', 'My first board'], ['session', 'The board for the time of day']])
// What a board can be for (boardModel.SESSIONS), as the member reads it.
export const SESSION_NAMES = Object.freeze([['premarket', 'Before the open'], ['market', 'During the session'], ['postclose', 'After the close']])
// key in the bag -> [allowed values, default]
const CHOICES = Object.freeze({
  spacing: [SPACING.map(o => o[0]), 'roomy'],
  style: [STYLES.map(o => o[0]), 'cards'],
  palette: [PALETTES.map(o => o[0]), 'classic'],
  openOn: [OPEN_ON.map(o => o[0]), 'last'],
})
export const LOOK_KEYS = Object.freeze([...Object.keys(CHOICES), 'noDrill'])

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
export const isCustom = settings => LOOK_KEYS.some(k => settings?.[k] !== undefined)
// The grid's gap for each spacing. Row height never changes: widgets are measured against it.
export const GAPS = Object.freeze({ roomy: 10, compact: 4 })
