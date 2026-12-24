// app/src/components/search/paletteRowKeys.js — the keyboard way to a result row's ☆ / 🔔 actions (Lane FU, 2026-12-23).
//
// The palette is a combobox: focus stays in its input and the arrows move a highlight (aria-activedescendant). The row
// actions were mouse-only (tabIndex -1, and the palette pins Tab to its input). Now, on the HIGHLIGHTED row:
//   · → at the end of the typed text, or Tab, moves focus to the row's first action (☆); ←/→ walk the actions;
//     ← from the first one goes back to the input. Tab / Shift+Tab walk the row's actions and its open alert form, and
//     past either end return to the input (so Tab never leaks out of the dialog, as before).
//   · ↑ / ↓ on an action go back to the input and move the highlight, as they would have there; a letter typed on an
//     action goes back to the input and is typed there. Enter / Space press the action (a native button). Esc closes
//     the palette, as everywhere in it.
// Everything is found from the DOM (the highlighted row is the input's aria-activedescendant; its line holds the actions,
// marked `data-row-act`), so the always-mounted palette passes nothing new: this lives in the lazy kit (the palette's
// chunk is counted in the phone's always-mounted bytes budget). Rail: CommandPalette.rowActionsKeys.test.jsx.

const FOCUSABLE = 'button[data-row-act], form select, form input, form button'

const paletteInput = (from) => from?.closest?.('[role="dialog"]')?.querySelector('input[role="combobox"]') || null

/** The highlighted row's line (the row button's parent, which holds its actions and its alert form), from the input. */
function activeLine(input) {
  const id = input?.getAttribute('aria-activedescendant')
  const row = id ? input.ownerDocument.getElementById(id) : null
  return row?.parentElement || null
}

const stops = (line) => (line ? [...line.querySelectorAll(FOCUSABLE)].filter((el) => !el.disabled) : [])

/** The palette input's keydown: → at the end of the text moves to the highlighted row's actions. True when taken. */
export function inputToRowActions(e) {
  if (e.key !== 'ArrowRight' || e.shiftKey || e.altKey || e.metaKey || e.ctrlKey) return false
  const input = e.currentTarget
  const end = input.value.length
  if (input.selectionStart !== end || input.selectionEnd !== end) return false
  const first = stops(activeLine(input)).find((el) => el.matches('button[data-row-act]'))
  if (!first) return false
  e.preventDefault()
  first.focus()
  return true
}

/** The palette's Tab trap: Tab walks the highlighted row's actions (and its open alert form) and comes back to the
 *  input past either end. True when it placed focus; false leaves the trap's own "back to the input". */
export function paletteTab(e) {
  const input = paletteInput(e.target)
  const line = activeLine(input)
  const list = stops(line)
  if (!input || !list.length) return false
  e.preventDefault()
  const ring = [input, ...list]
  const at = ring.indexOf(e.target)
  const next = ring[(Math.max(0, at) + (e.shiftKey ? ring.length - 1 : 1)) % ring.length]
  next.focus()
  return true
}

/** keydown on a ☆ / 🔔 action. */
export function onRowActionKey(e) {
  const btn = e.currentTarget
  const input = paletteInput(btn)
  if (!input) return
  const acts = [...(btn.parentElement?.querySelectorAll('button[data-row-act]') || [])]
  const i = acts.indexOf(btn)
  if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
    e.preventDefault()
    const to = e.key === 'ArrowRight' ? acts[i + 1] : (i > 0 ? acts[i - 1] : input)
    to?.focus()
  } else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
    e.preventDefault()
    input.focus()
    // the same key, now on the input, so the highlight moves exactly as it would have (React reads native events)
    input.dispatchEvent(new KeyboardEvent('keydown', { key: e.key, bubbles: true, cancelable: true }))
  } else if (e.key.length === 1 && e.key !== ' ' && !e.metaKey && !e.ctrlKey && !e.altKey) {
    input.focus() // the character lands in the input (focus moved before the browser types it)
  }
}
