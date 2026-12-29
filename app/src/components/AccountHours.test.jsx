// THE ACCOUNT'S WORD ON EXTENDED HOURS, AS THE DEVICE STORE HEARS IT (2026-12-29, components/AccountHours.jsx). Until the
// member's settings are really read the defaults stand in, and theirs is ON. That is no word at all: neither a yes (nothing
// is downloaded for it) nor a no (the page is still waiting, extHours.accountHoursPending, and says so to the device worker).
import { render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({ now: {} }))
vi.mock('../hooks/usePreferences', () => ({ default: () => ({ loading: false, provisional: false, readFailed: false, prefs: {}, ...state.now }) }))
vi.mock('./chart/pane/ownChartSettings', () => ({ resolveOwnChartMergedSettings: (prefs) => prefs.chart_settings ?? { extendedHoursShading: true } }))
import AccountHours from './AccountHours'
import { accountHoursPending, ethPacksWanted, _resetExtHours } from '../data/deviceStore/extHours'

afterEach(() => { _resetExtHours() })

it('settings not read yet, provisional, or that could not be read: still waiting; read: a yes or a no', () => {
  _resetExtHours({ on: true })
  const heard = (now) => { state.now = now; r.rerender(<AccountHours />); return [accountHoursPending(), ethPacksWanted()] }
  state.now = { loading: true }
  const r = render(<AccountHours />)
  expect([accountHoursPending(), ethPacksWanted()]).toEqual([true, false])
  expect(heard({ provisional: true })).toEqual([true, false])
  expect(heard({ readFailed: true })).toEqual([true, false])
  expect(heard({ prefs: { chart_settings: { extendedHoursShading: false } } }), 'a no').toEqual([false, false])
  expect(heard({ prefs: { chart_settings: { extendedHoursShading: true } } }), 'a yes').toEqual([false, true])
  r.unmount()
})
