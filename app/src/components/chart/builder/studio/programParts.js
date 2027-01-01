// app/src/components/chart/builder/studio/programParts.js
//
// WHAT IS IN A PROGRAM, READ OFF THE PROGRAM ITSELF (2026-12-30, plan step 3: "big requests become a visible parts list").
//
// A build with several parts was described only in the reply's sentences. This lists what the program really holds: each
// output it draws, by the name the settings show, then the tables, lines, labels and boxes it draws, and its messages.
// Tapping one starts a message about that part, so a change can be asked for by its name.
//
// ⛔ NEVER A COPY OF THE REQUEST. The ask's own words are not cut up and ticked: a list like that would claim that a part is
// right, and only the member can say so. A part that was asked for and is missing stays under "Not included".
import { outputNamer } from '../authoring/readback'
import { codeOnly } from '../editor/programText'
import { plainText } from './plainWords'

/** Fewer parts than this is one thing drawn: the reply has already said it. */
export const PARTS_MIN = 3
/** The most parts listed by name; the rest are counted. */
export const PARTS_MAX = 10

/** What a program draws besides its outputs: the call in its code, and the part's name. */
const DRAWN = Object.freeze([
  [/\bbar\s*\.\s*(?:table|rows)\s*\(/, 'Table'],
  [/\bbar\s*\.\s*(?:line|polyline)\s*\(/, 'Drawn lines'],
  [/\bbar\s*\.\s*box\s*\(/, 'Boxes'],
  [/\bbar\s*\.\s*linefill\s*\(/, 'Shading between lines'],
  [/\bbar\s*\.\s*label\s*\(/, 'Labels'],
])
const MESSAGES = /\balerts\s*[:,}]/

/** The names of the parts a JavaScript indicator holds, in the order it declares them; [] for any other kind. */
export function programParts(def) {
  if (!def || !def.compute || def.compute.kind !== 'script' || typeof def.compute.source !== 'string') return []
  const nameOf = outputNamer(def)
  const names = []
  const add = (name) => { if (name && !names.includes(name)) names.push(name) }
  for (const p of Array.isArray(def.plots) ? def.plots : []) {
    if (p && typeof p.key === 'string' && !p.hidden && p.style !== 'hlines') add(plainText(nameOf(p.key)))
  }
  const code = codeOnly(def.compute.source)
  for (const [call, name] of DRAWN) if (call.test(code)) add(name)
  if (MESSAGES.test(code)) add('Alert messages')
  return names
}

/** What the panel lists: `{shown, more}`, or null for a program with too few parts to need a list. */
export function partsShown(def) {
  const names = programParts(def)
  if (names.length < PARTS_MIN) return null
  const shown = names.length === PARTS_MAX + 1 ? names : names.slice(0, PARTS_MAX)
  return { shown, more: names.length - shown.length }
}

const STARTED = /^Change [^\n]{1,80}: $/
/** The message box after a part is tapped: a message about it, or, where the member has already written, their words kept. */
export function messageAbout(name, written = '') {
  if (!written.trim() || STARTED.test(written)) return `Change ${name}: `
  return `${written.replace(/\s+$/, '')} ${name} `
}
