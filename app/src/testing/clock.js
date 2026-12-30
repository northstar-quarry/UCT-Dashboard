// A date leaves its year out in the current year only ("Oct 5", and a year later "Oct 5, 2026"). A test that reads such a date
// stands in its fixtures' year: on the real clock it would fail on the next New Year's Day.
import { afterEach, beforeEach } from 'vitest'
import { pinWallClock } from './pinnedWallClock'

/** Every test of the file starts at `iso`, and the clock runs on from there. */
export function standAt(iso) {
  let pin
  beforeEach(() => { pin = pinWallClock(iso) })
  afterEach(() => { pin.restore() })
}
