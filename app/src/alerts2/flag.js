// app/src/alerts2/flag.js — Alerts v2 is the only alerts experience since 2026-12-28 (owner: "lets get this live");
// the v1 widget, quick-add and old bell sound are gone, so there is no switch left here.
// The Test buttons (widget, bell, a row's bell) are for building and testing: on localhost only. A member previews the
// center alert from Alert settings → Center alert → Preview.
export const ALERTS_TEST_TOOLS = !!import.meta.env?.DEV
