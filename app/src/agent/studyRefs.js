// Research S4-2 (C:/w/RESEARCH-S4-BROWSER-DESIGN.md): a STUDY step's server result-store refs, carried by reference.
//
// A study capability (S4-3) answers with `studyRefs`: the `rs:<turn>:<node>` refs of the results the server stored for
// THIS member. They are value-free strings. The executor records them on the local outcome row
// (`outcomeData.study_refs`) and planner v2 puts them on the isolated step result, so the server's study.forward can
// give the model what its one door allows. The member's values never travel with them: only refs matching REF pass,
// de-duplicated, at most MAX. The server validates them again (api/routers/uct_agent.py `_study_refs`).

export const REF = /^rs:[A-Za-z0-9_.-]{1,80}:[A-Za-z0-9_.-]{1,40}$/
export const MAX = 4

/** The valid study refs in `v` (an array), in order, de-duplicated, at most MAX; [] for anything else. */
export function studyRefsOf(v) {
  if (!Array.isArray(v)) return []
  const out = []
  for (const x of v) {
    if (typeof x === 'string' && REF.test(x) && !out.includes(x)) out.push(x)
    if (out.length >= MAX) break
  }
  return out
}
