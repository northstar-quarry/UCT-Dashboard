// app/src/components/chart/builder/studio/insightLane.js
//
// Which of the editor's readers the conversation dock offers (`DockInsight.jsx`), and their names. Pure.

export const INSIGHT_LABEL = Object.freeze({ formula: 'Why did it fire?', script: 'Why did it fire?', pine: 'Inspect a bar' })

/** Which reader the dock offers: 'formula', 'script' (a JavaScript program the conversation is about), 'pine', or null (a built-in, nothing built). */
export function insightLane({ working = null, workingScript = null } = {}) {
  if (working && working.compute && working.compute.kind === 'ast' && working.compute.ast) return 'formula'
  // a program is the conversation's WORKING SCRIPT, never the bench's formula (`useIndicatorConversation.workingScript`); one
  // added beside another indicator (`companion`) is not the one the conversation is about
  if (working || !workingScript || workingScript.companion || typeof workingScript.source !== 'string' || !workingScript.source.trim()) return null
  return workingScript.lane === 'pine' ? 'pine' : workingScript.lane === 'js' ? 'script' : null
}
