// Create Indicator's right workspace dock. Width = 40% of the pane, clamped to
// [MIN, MAX] (MAX is the Slice 1 panel's own width): a wide /charts pane gets the
// full 360, a ~750px drill-board chart gets 300 and keeps ~450 of chart. Below
// MIN + MIN_CHART the chart would be a sliver, so the dock overlays instead.
export const STUDIO_DOCK_W_MAX = 360
export const STUDIO_DOCK_W_MIN = 300
export const STUDIO_DOCK_MIN_CHART_W = 340
//
// ⭐ (2026-12-02) THE MEMBER'S OWN WIDTH. The split is resizable: the studio reports the width the member dragged the
// conversation to (`chosen`), and it wins over the 40% rule, clamped so the conversation never goes under MIN and the
// chart never under MIN_CHART (on a pane with no room for both, MIN).
export function studioDockWidth(outerWidth, chosen = null) {
  const known = Number.isFinite(outerWidth) && outerWidth > 0
  if (Number.isFinite(chosen) && chosen > 0) {
    const most = known ? Math.max(STUDIO_DOCK_W_MIN, outerWidth - STUDIO_DOCK_MIN_CHART_W) : STUDIO_DOCK_W_CHOSEN_MAX
    return Math.round(Math.max(STUDIO_DOCK_W_MIN, Math.min(chosen, most, STUDIO_DOCK_W_CHOSEN_MAX)))
  }
  if (!known) return STUDIO_DOCK_W_MAX
  return Math.max(STUDIO_DOCK_W_MIN, Math.min(STUDIO_DOCK_W_MAX, Math.round(outerWidth * 0.4)))
}
/** The widest a member can drag the conversation (a wide screen still keeps a real chart). */
export const STUDIO_DOCK_W_CHOSEN_MAX = 760
