// Which Settings page an address opens (owner's pick B, 2026-12-06). No section: the overview home. The retired
// section names still forward, because Support articles, the Landing footer and the agent link to them.
export const SECTION_ALIASES = {
  preferences: 'notifications', // the old "Preferences" held alert sounds and push; the rest moved too
  legal: 'privacy',             // "Data & Legal" is now "Privacy & data"
}

export function resolveSection(raw, ids) {
  if (!raw) return 'home'
  if (ids.includes(raw)) return raw
  const to = SECTION_ALIASES[raw]
  return to && ids.includes(to) ? to : 'home'
}
