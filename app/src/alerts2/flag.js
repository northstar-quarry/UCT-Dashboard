// app/src/alerts2/flag.js — Alerts v2 is OFF unless the build asks for it (localhost: VITE_ALERTS_V2=1).
// It stays a build flag until the owner approves the design; nothing in production changes before then.
export const ALERTS_V2 = import.meta.env?.VITE_ALERTS_V2 === '1'
// The Test buttons (widget, bell, a row's bell) are for building and testing: on localhost only. A member previews the
// center alert from Alert settings → Center alert → Preview.
export const ALERTS_TEST_TOOLS = !!import.meta.env?.DEV
