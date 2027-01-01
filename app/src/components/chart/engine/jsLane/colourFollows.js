// app/src/components/chart/engine/jsLane/colourFollows.js
//
// (2027-01-01) A COLOUR SETTING MOVES THE LINE IT IS NAMED FOR. A program declared "Swing high colour" and drew "Previous
// swing high" in the same colour, written a second time as a fixed one: the member changed the setting and the line stayed
// red, under a reply that called every colour a setting (4 of 184 builds read back).
//
// An output with ONE fixed colour follows a colour setting when that setting's default IS that colour and the two names
// share a word, and only one setting does. `$key` is the definition's own reference (`defSchema.substitute`), so the chart
// draws the default exactly as before and nothing moves until the member changes the setting. ⛔ Never by colour alone:
// white text and a white line are not one thing because both are white.
const DRAWN = new Set(['line', 'stepline', 'area', 'histogram', 'markers'])
const SAYS_NOTHING = new Set(['colour', 'color', 'colours', 'colors', 'line', 'lines', 'label', 'labels', 'text', 'marker', 'markers',
  'mark', 'arrow', 'arrows', 'dot', 'dots', 'bar', 'bars', 'fill', 'shade', 'background', 'table', 'box', 'the', 'of', 'and', 'for', 'a', 'in', 'on', 'to'])
const wordsOf = (name) => new Set(String(name || '').toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 1 && !SAYS_NOTHING.has(w)))
const hex = (c) => {
  const s = typeof c === 'string' ? c.trim().toLowerCase() : ''
  return /^#[0-9a-f]{8}$/.test(s) && s.endsWith('ff') ? s.slice(0, 7) : /^#(?:[0-9a-f]{6}|[0-9a-f]{8})$/.test(s) ? s : null
}

/** `plots` with each fixed colour that belongs to one of `inputs` written as that setting: the same array when none does. */
export function coloursFollow(plots, inputs) {
  const settings = (Array.isArray(inputs) ? inputs : []).filter((i) => i && i.type === 'color' && hex(i.default))
  if (!settings.length || !Array.isArray(plots)) return plots
  let moved = false
  const out = plots.map((p) => {
    const own = p && DRAWN.has(p.style) && p.hidden !== true && p.colorMode === undefined ? hex(p.color) : null
    if (!own) return p
    const words = wordsOf(p.label)
    const mine = settings.filter((i) => hex(i.default) === own && [...wordsOf(i.label)].some((w) => words.has(w)))
    if (mine.length !== 1) return p
    moved = true
    return { ...p, color: `$${mine[0].key}` }
  })
  return moved ? out : plots
}
