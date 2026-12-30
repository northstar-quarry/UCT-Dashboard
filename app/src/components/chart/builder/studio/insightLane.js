// app/src/components/chart/builder/studio/insightLane.js
//
// Which of the editor's readers the conversation dock offers (`DockInsight.jsx`), and their names. Pure.

export const INSIGHT_LABEL = Object.freeze({ formula: 'Why did it fire?', script: 'Why did it fire?', pine: 'Inspect a bar' })

/** Which reader the dock offers: 'formula', 'script' (a JavaScript program), 'pine', or null (a built-in, nothing built). */
export function insightLane({ working = null, workingScript = null } = {}) {
  if (working && working.compute && working.compute.kind === 'ast' && working.compute.ast) return 'formula'
  if (working && working.compute && working.compute.kind === 'script' && typeof working.compute.source === 'string'
    && working.compute.source.trim()) return 'script'
  if (!working && workingScript && workingScript.lane === 'pine' && typeof workingScript.source === 'string'
    && workingScript.source.trim()) return 'pine'
  return null
}
