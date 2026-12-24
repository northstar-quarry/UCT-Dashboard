// app/src/components/chart/builder/studio/changedWords.js
//
// The one line that says what a follow-up changed, from the comparison `whatChanged.js` made at the turn
// (`entry.changed`). No imports: `dockText.js` reads it, and that file stays a pure function of the entry.

/** At most this many things are named in the line; the rest are counted. */
export const CHANGED_MAX = 5

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v)
const listed = (names) => (names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}` : names[0])

/** The one line under a reply: "What changed: ...". '' when there is nothing to say. */
export function changedLine(diff) {
  if (!isObj(diff) || !isObj(diff.settings) || !isObj(diff.outputs)) return ''
  const arr = (v) => (Array.isArray(v) ? v : [])
  const items = [
    ...arr(diff.settings.changed).map((c) => `${c.name} is now ${c.to} (it was ${c.from})`),
    ...arr(diff.settings.added).map((s) => `New setting: ${s.name}${s.value ? ` (${s.value})` : ''}`),
    ...arr(diff.settings.removed).map((s) => `Setting removed: ${s.name}`),
    ...(arr(diff.outputs.added).length ? [`Now also draws ${listed(arr(diff.outputs.added))}`] : []),
    ...(arr(diff.outputs.removed).length ? [`No longer draws ${listed(arr(diff.outputs.removed))}`] : []),
  ]
  if (!items.length) return ''
  const shown = items.slice(0, CHANGED_MAX)
  const more = items.length - shown.length
  return `What changed: ${shown.join('. ')}.${more > 0 ? ` And ${more} more.` : ''}`
}
