// V2 FAST-PATH YIELD (UCT_AGENT_V2_FASTPATH_YIELD_ENABLED=1 → /api/agent/config `v2_fastpath: 'yield'`; DARK, default off).
// The STRUCTURAL declaration of what still answers instantly when planner v2 owns a message (useAgent.js `v2Owns`).
// Decided by the reader's KIND and by the result KIND, never by phrase.
//
// ⛔ CENSUS RULE (v2FastpathYieldCensus.test.js): every language reader useAgent's legacy instant path calls (an import from
// READER_MODULES, called between `const v2Owns` and the end of the legacy instant path) must have a row here. A reader with
// no row YIELDS (v2Yields defaults to true), so a NEW reader cannot answer a v2 message by accident.

/** The general reader's result kinds that stay instant under yield: UCT's own controls and the agent's own Undo. */
export const V2_YIELD_SAFE_KINDS = Object.freeze(['undo', 'confirm', 'subset', 'dismiss'])

/**
 * Every language reader the legacy instant path calls, by name. One of:
 *  - 'yield':         skipped when v2 owns the message (its call site reads v2Yields('<name>', v2Owns));
 *  - 'safe':          runs as today (refusals, guide follow-through, UI-started authoring);
 *  - 'kind-filtered': runs, but only a result whose kind is in V2_YIELD_SAFE_KINDS is kept (useAgent `fast0`);
 *  - 'downstream':    reads only a kept reader result (so under yield it sees a SAFE kind or nothing), never the message alone.
 */
export const V2_YIELD_READERS = Object.freeze({
  // NLM-1 (routing v2) block: ordinal rescoping, elliptical rewrite, follow-up ops
  rescopeOrdinal: 'yield', nlm1Rewrite: 'yield', resolveFollowUpOps: 'yield',
  retargetCorrection: 'yield',                    // "no, the right one": Undo then the same change elsewhere
  multiChartPlan: 'yield',                        // grids / side by side / "look like"
  resolveFollowUp: 'yield',                       // conversation follow-ups (both call sites)
  confirmAlternate: 'yield',                      // "apply it" read as a capability phrase with nothing waiting
  saveReferent: 'yield',                          // "save it" target ask
  planCompound: 'yield',                          // multi-clause plans
  resolveReference: 'kind-filtered',              // its ops pass the kind filter (which drops 'say'); a refusal is answered by the earlier branch
  fastParse: 'kind-filtered', subjectTarget: 'kind-filtered', pluralTarget: 'kind-filtered',
  doItForMe: 'safe',                              // guide "do it for me": replays a walkthrough UCT showed
  protectedRenameRefusal: 'safe',                 // a refusal
  snapshotOf: 'safe',                             // a board-state snapshot for the referent tracker: reads no words
  takeAuthoringIntent: 'safe', peekAuthoringIntent: 'safe', clearAuthoringIntent: 'safe', authoringOp: 'safe', isCancelWords: 'safe',
  isWorkspaceRequest: 'downstream', workspaceConflict: 'downstream', workspaceQuestion: 'downstream',
  compareSubjectElsewhere: 'downstream', clausesNameDifferentCharts: 'downstream', planCreatedReference: 'downstream',
  bindCreated: 'downstream', resolveDeictic: 'downstream', chartsNamedBy: 'downstream', changeWordsOf: 'downstream',
  chartRefOf: 'downstream', selectedChart: 'kind-filtered', wordsNameASet: 'downstream', matchPosition: 'downstream',
})

/** The modules whose exports are language readers (the census scans calls to their imports). */
export const READER_MODULES = Object.freeze(['./references', './conversation', './fastPath', './multiChart', './compound',
  './nlm1/followups', './nlm1/followupOps', './nlm1/plans', './deixis', './createdBinding', './capabilities/comparePhrases',
  './capabilities/guide', './capabilities/indicatorAuthoring', './protectedLayouts', './indicatorEntry'])

/** Does this reader step aside because v2 owns the message? Unknown readers yield (the census default). */
export function v2Yields(name, v2Owns) {
  if (!v2Owns) return false
  const c = V2_YIELD_READERS[name]
  return !(c === 'safe' || c === 'kind-filtered' || c === 'downstream')
}

/** Is a general-reader result of this kind kept? Under yield only V2_YIELD_SAFE_KINDS. */
export function v2KeepsKind(kind, v2Owns) {
  return !v2Owns || V2_YIELD_SAFE_KINDS.includes(kind)
}
