// The width a library rail decision should use: the pane's width as drawn on screen.
//
// ⛔ The board's Text size setting shrinks or grows a widget body with CSS `zoom` (Small = 0.9, Large = 1.1,
// boardDensity.css). Inside a zoomed body `clientWidth` is in the body's own unzoomed px, so a 483px-wide
// Watchlist read 537 under Small text, crossed RAIL_SIDE_MIN_W (520) and opened its list rail beside a table
// that had no room for it (owner audit 12-08: Snug, Dense and Terminal all "opened the list picker").
// `currentCSSZoom` is the element's effective zoom (ancestors included); a transform (the Widget settings
// preview's scale) is not zoom and is rightly ignored, so the preview decides exactly as the board does.
export function railPaneWidth(el) {
  if (!el) return 0
  const z = el.currentCSSZoom
  return el.clientWidth * (typeof z === 'number' && z > 0 ? z : 1)
}
