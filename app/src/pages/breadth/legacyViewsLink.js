/**
 * The retired Views tab (2026-11-30): where its old `?view=` links land now.
 * The four chart lenses became Charts studies (same keys as Charts' `?study=`), the analogue
 * deck became the Analogues tab, and every board (and a `?compare=` quad) lands on Today.
 */
export const STUDY_VIEWS = new Set(['clock', 'divergence', 'rotation', 'ribbon'])

/** @param {string|null|undefined} view  the old `?view=` value */
export function legacyViewsTab(view) {
  if (STUDY_VIEWS.has(view)) return 'charts'
  if (view === 'analogues') return 'charts'
  return 'overview'
}
