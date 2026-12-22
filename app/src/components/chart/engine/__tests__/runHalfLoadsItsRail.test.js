// @vitest-environment node
// app/src/components/chart/engine/__tests__/runHalfLoadsItsRail.test.js
//
// ─── ⭐⭐ THE RUN HALF LOADS THE OBJECT RAIL IT ASKS FOR: NO CHART NEEDED, AND NO SECOND REGISTRATION ───
//
// (2026-12-22) `nativeRegistry.js` refuses a run half `run-half:rail-not-loaded` when no object rail is registered
// (`runHalfRailSeam.js`), and the rail registered itself only when `binder.js` loaded it ("every chart has it"). So a run
// half asked with no chart loaded was refused: a hidden dependency. Engine tests that run a member door with no chart
// had the rail only through the door's graph, which reached the whole sheet through a cycle; cutting the cycle
// (builder/memberPane/memberDoorNoSheetCycle.test.js) turned them red. A run half asks the runtime lane before the rail,
// and the lane (`runtime/runtimeAsync.js`) now imports the rail itself.
//   1. the runtime lane installed, with no chart and no binder: the rail is registered, the rail module's own function;
//   2. loading `binder.js` as well (every chart does) leaves the same one registered: one evaluation, one registration.
// This file loads neither the binder nor a chart before (1): the dynamic imports below are the whole graph it reads.
import { describe, it, expect } from 'vitest'

describe('⭐⭐ the run half loads the object rail it asks for', () => {
  it('1. the runtime lane installed with no chart loaded has the object rail registered', async () => {
    // the module that installs the lane (`ensureRuntimeLane`); loading it is all a client needs for the rail
    await import('../runtime/runtimeAsync.js')
    const { registeredRunHalfObjectRail } = await import('../runHalfRailSeam.js')
    // read BEFORE this file imports the rail module itself (importing it registers it)
    const registered = registeredRunHalfObjectRail()
    expect(registered, 'with no rail registered every run half is refused run-half:rail-not-loaded').toBeTypeOf('function')
    const { runHalfObjectRail } = await import('../runHalfObjectRail.js')
    expect(registered).toBe(runHalfObjectRail)
  })

  it('2. a chart loading the binder too registers nothing a second time', async () => {
    const { registeredRunHalfObjectRail } = await import('../runHalfRailSeam.js')
    const before = registeredRunHalfObjectRail()
    await import('../binder.js')
    expect(registeredRunHalfObjectRail()).toBe(before)
    expect(typeof before).toBe('function')
  })
})
