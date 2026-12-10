// app/src/components/chart/builder/studio/insightLane.js
//
// Which of the editor's readers the conversation dock offers (`DockInsight.jsx`), and their names. Pure.

export const INSIGHT_LABEL = Object.freeze({ formula: 'Why did it fire?', pine: 'Inspect a bar' })

/** Which reader the dock offers: 'formula', 'pine', or null (a JavaScript script, a built-in, nothing built). */
export function insightLane({ working = null, workingScript = null } = {}) {
  if (working && working.compute && working.compute.kind === 'ast' && working.compute.ast) return 'formula'
  if (!working && workingScript && workingScript.lane === 'pine' && typeof workingScript.source === 'string'
    && workingScript.source.trim()) return 'pine'
  return null
}
