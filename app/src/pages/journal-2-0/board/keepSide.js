// A widget named for one side of the results holds that side only. The engine ranks and cuts to ten; when fewer than ten
// symbols lost money the list ran on into the winners, under "Symbols that cost the most". `keep` is the catalogue's:
// 'losses' or 'gains'. Rows left out are not "more not shown": they were never what the widget is about.
export const KEPT_NONE = Object.freeze({ losses: 'Nothing lost money here.', gains: 'Nothing made money here.' })
const TEST = { losses: v => v < 0, gains: v => v > 0 }

export function keepSide(payload, keep) {
  const test = TEST[keep]
  if (!test || !Array.isArray(payload?.rows)) return payload
  const rows = payload.rows.filter(r => Number.isFinite(r?.v1) && test(r.v1))
  return rows.length === payload.rows.length ? payload : { ...payload, rows }
}
