// app/src/lib/displayPrefs.js
//
// ─── THE MEMBER'S DISPLAY PREFERENCES: UP/DOWN COLOURS ────────────────────────────────────────────────────────────
//
// Top-tier audit round 2 §3 (Lane A). About 1 in 12 men cannot tell the app's green from its red. Robinhood and Webull
// offer another pair; so does this, per account (the `updown_colors` preference, cross-device).
//
// HOW IT IS APPLIED: `data-updown` on <html>. styles/tokens.css re-points the up/down tokens under it (`--gain` /
// `--loss`, their -bg/-border tints, the text inks `--success-ink` / `--danger-ink`, and so `--m-up` / `--m-down` /
// `--m-up-ink` / `--m-down-ink`, which read them), for the dark and the light family. Anything that colours up/down
// through a token follows at once, and canvas charts that read the tokens re-read them (lib/theme/useThemeInk watches
// this attribute). The default (green/red) sets no attribute at all, so a member who never picks sees exactly today.
//
// ⛔ Candles on the price chart are NOT tokens: they are the member's Chart Settings colours (Chart Settings > Candles),
//   so this does not repaint them. Settings says so next to the picker.
// ⛔ Red up / green down (some Asian markets) is deliberately NOT offered: `--loss` is also the app's error colour
//   (`--color-danger: var(--loss)`), so swapping the pair would paint every error green. It needs the error colour split
//   from the down colour first.
//
// Pure, no React. `components/a11y/DisplayPrefsHost.jsx` applies it for the signed-in member.

export const UPDOWN_DEFAULT = 'green-red'

/** The pairs a member can pick. The server accepts exactly these ids (api/routers/auth.py `_CLOSED_VALUES`,
 *  tests/test_preference_value_validation.py re-derives the list from this array). */
export const UPDOWN_PALETTES = Object.freeze([
  Object.freeze({ id: 'green-red', label: 'Green up, red down', hint: 'The standard colours.' }),
  Object.freeze({ id: 'blue-orange', label: 'Blue up, orange down', hint: 'Easier to tell apart with red-green colour blindness.' }),
])

const IDS = new Set(UPDOWN_PALETTES.map((p) => p.id))

/** The palette a stored value means: an unknown or empty value is the default. */
export function upDownPalette(value) {
  return typeof value === 'string' && IDS.has(value) ? value : UPDOWN_DEFAULT
}

/** Put the palette on an element (<html>): the default removes the attribute. */
export function applyUpDown(el, value) {
  if (!el?.dataset) return
  const id = upDownPalette(value)
  if (id === UPDOWN_DEFAULT) delete el.dataset.updown
  else el.dataset.updown = id
}
