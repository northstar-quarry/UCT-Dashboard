// The stored `shortcut_overrides` preference, read: {command: "Alt+K"}, or {} for anything else.
//
// A leaf on purpose (Lane E2, 2026-12-23): Settings' home counts the member's custom keys ("Changed from
// default"), and `shortcutOverrides.js` imports the chart's whole shortcut table, which reaches the chart
// engine through the indicator catalogue. `shortcutOverrides.js` re-exports this, so there is one reader.
export function readOverrides(raw) {
  let v = raw
  if (typeof raw === 'string') { try { v = JSON.parse(raw) } catch { return {} } }
  return v && typeof v === 'object' && !Array.isArray(v) ? v : {}
}
