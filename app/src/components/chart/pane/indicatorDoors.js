// app/src/components/chart/pane/indicatorDoors.js
//
// ⭐⭐ (2026-12-30) CHART SETTINGS → INDICATORS' DOORS ONTO THE CHART IT WAS OPENED FROM: create an indicator, open the
// builder on one of its doors, and the member's own indicators' doors (modify, edit, a copy, an alert). One copy, for
// every host of that window. ⚰️ They were written inside the single chart's pane, and the Multi Chart grid mounts the
// same window without them: on a grid the window had no way to create an indicator, and no row under Your indicators
// had a button (measured on production, 2026-12-30).
//
// `api()` answers the chart's toolbar API at CALL time (StockChart's `toolbarApiRef`), or null. Nothing here mounts a
// builder: the one builder and the one studio live in the chart's own toolbar (`BuilderSheet.test.jsx`).
//
// ⛔ THE WINDOW CLOSES FIRST, DELIBERATELY. `BuilderSheet` is a `Sheet`: it installs a body-scroll lock and an Escape
// handler that calls `stopPropagation()`, while the settings window installs its own Escape handler on `window`. Two
// open at once means one Escape closes the wrong surface. The two doors that can say no where the member is looking
// (an alert, plain words) close it only once they opened.

import { sendSeedFrom } from '../builder/agentSeams'
import { modifyDefinition } from './modifyDoor'

export function makeIndicatorDoors(api, closeSettings) {
  /** `opts.description` (Indicators → "Build “…” with the UCT Agent") is pre-filled into the start view, never sent. */
  const onCreateFormula = (opts = null) => {
    closeSettings()
    try { api()?.openFormulaBuilder?.(opts && typeof opts.description === 'string' ? { description: opts.description } : undefined) } catch { /* noop */ }
  }
  /** "Paste a TradingView script · Start from a picture · Write a formula": 'pine' | 'image' | 'formula'. */
  const onOpenBuilderDoor = (door) => {
    closeSettings()
    try { api()?.openIndicatorDoor?.(door) } catch { /* noop */ }
  }
  /** The studio, with the words typed in the window PREFILLED; sent as the first turn only when the member submitted
   *  them there (`sendSeedFrom`). */
  const onCreateIndicator = (opts = null) => {
    closeSettings()
    const seed = opts && typeof opts.seed === 'string' ? opts.seed : ''
    try {
      if (seed) api()?.openCreateIndicatorFor?.(sendSeedFrom(opts) ? { seed, send: true } : { seed })
      else api()?.openCreateIndicator?.()
    } catch { /* noop */ }
  }
  const definitionDoors = {
    canModify: () => { try { return !!api()?.canModifyWithIntelligence?.() } catch { return false } },
    // `seed`: the inspector's plain-words bar. The window closes only when they were placed (`modifyDoor.js`).
    modify: (defId, opts = null) => modifyDefinition(api(), defId, opts, closeSettings),
    editFormula: (defId) => { closeSettings(); try { return api()?.openFormulaEditor?.({ defId }) ?? false } catch { return false } },
    customCopy: async (def, inputs) => {
      closeSettings()
      try { return (await api()?.createCustomCopy?.({ def, inputs })) ?? { ok: false } } catch { return { ok: false } }
    },
    // The chart's own alert form on this saved indicator. False means it is not on this chart, and the row says so.
    setAlert: (defId) => {
      let opened = false
      try { opened = !!api()?.openAlertsOnDefinition?.(defId) } catch { opened = false }
      if (opened) closeSettings()
      return opened
    },
  }
  return { onCreateFormula, onOpenBuilderDoor, onCreateIndicator, definitionDoors }
}
