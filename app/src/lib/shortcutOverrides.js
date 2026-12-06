// Custom chart shortcuts (Settings > Charts, owner's pick B, 2026-12-06).
//
// A member may give a chart command an EXTRA chord, always Alt (+Shift) + a letter or digit. The remapper
// (components/ShortcutRemapper.jsx) catches that chord and replays the command's DEFAULT key on the same element,
// so every chart matcher (keyboardShortcuts.js, StockChart's Alt block, ChartPane) is untouched and the default
// key keeps working. Stored in the `shortcut_overrides` preference as {command: "Alt+K"}.
import { SHORTCUTS } from '../components/chart/keyboardShortcuts'
import { CUSTOM_CHART_KEYS } from '../pages/command/shortcutRegistry'

const SHIFT_DIGIT = { 1: '!', 2: '@', 3: '#', 4: '$', 5: '%', 6: '^', 7: '&', 8: '*', 9: '(', 0: ')' }
const PLAIN = /^((Ctrl|Alt|Shift)\+)*([A-Z0-9]|Esc)$/

export function parseChord(text) {
  const s = String(text || '').trim()
  if (!PLAIN.test(s)) return null
  const parts = s.split('+')
  const base = parts.pop()
  const mods = new Set(parts)
  const shift = mods.has('Shift')
  if (base === 'Esc') return { alt: mods.has('Alt'), shift, ctrl: mods.has('Ctrl'), code: 'Escape', key: 'Escape' }
  const digit = /^[0-9]$/.test(base)
  return {
    alt: mods.has('Alt'), shift, ctrl: mods.has('Ctrl'),
    code: digit ? `Digit${base}` : `Key${base}`,
    key: digit ? (shift ? SHIFT_DIGIT[base] : base) : (shift ? base : base.toLowerCase()),
  }
}

export function chordOfEvent(e) {
  const m = /^(Key([A-Z])|Digit([0-9]))$/.exec(e.code || '')
  if (!m) return null
  return [e.ctrlKey || e.metaKey ? 'Ctrl' : null, e.altKey ? 'Alt' : null, e.shiftKey ? 'Shift' : null, m[2] || m[3]]
    .filter(Boolean).join('+')
}

export function remappable() {
  return SHORTCUTS.filter((s) => parseChord(s.keys))
}

export function readOverrides(raw) {
  let v = raw
  if (typeof raw === 'string') { try { v = JSON.parse(raw) } catch { return {} } }
  return v && typeof v === 'object' && !Array.isArray(v) ? v : {}
}

/** null when the chord may be given to `command`; otherwise the sentence to show. */
export function validateOverride(command, chord, overrides) {
  if (!remappable().some((s) => s.command === command)) return 'That command cannot have a custom key.'
  const p = parseChord(chord)
  if (!p || !p.alt || p.ctrl || p.code === 'Escape') return 'Use Alt (or Alt+Shift) with a letter or number.'
  if (SHORTCUTS.some((s) => s.keys === chord)) return `${chord} is already a chart shortcut.`
  if (Object.entries(overrides || {}).some(([c, k]) => c !== command && k === chord)) return `${chord} is already one of your shortcuts.`
  const base = p.code.replace(/^(Key|Digit)/, '').toLowerCase()
  if (!(p.shift ? CUSTOM_CHART_KEYS.altShift : CUSTOM_CHART_KEYS.alt).includes(base)) return `${chord} is used elsewhere in UCT or by the browser. Pick another.`
  return null
}

/** Map of custom chord → the parsed DEFAULT chord it stands for. Invalid entries are skipped. */
export function buildRemap(overrides) {
  const out = new Map()
  for (const [command, chord] of Object.entries(overrides || {})) {
    if (validateOverride(command, chord, overrides)) continue
    const def = SHORTCUTS.find((s) => s.command === command)
    const target = def && parseChord(def.keys)
    if (target) out.set(chord, target)
  }
  return out
}

export function eventInitFor(p) {
  return { key: p.key, code: p.code, altKey: p.alt, shiftKey: p.shift, ctrlKey: p.ctrl, metaKey: false, bubbles: true, cancelable: true }
}
