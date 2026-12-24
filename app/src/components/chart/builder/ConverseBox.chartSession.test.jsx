// (2026-12-24) THE BUILDER SHEET'S OWN BOX TELLS THE DOOR THE CHART'S SESSION VIEW, as the studio does: the door's
// self-check reads the bars this view draws (api/services/door_chart_view.py). The sheet hands the box the chart's
// settings (`ChartToolbar`'s `<BuilderSheet settings={cs}>`); the view is read from them with the one helper
// (`authoring/chartSession.sessionOfSettings`). A sheet with no chart settings (the Screener's) sends no view.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, cleanup, fireEvent, act } from '@testing-library/react'
import { parseFormula } from '../engine/ast/parse'
import { clearUserDefinitions } from '../engine/nativeRegistry'
import { converseBody } from './authoring/converseClient'

vi.mock('./editor/PreviewPane', () => ({ default: () => null }))

import ConverseBox from './ConverseBox'

const C = 'uct.authoring.patch/1'
const spy = () => vi.fn(async ({ state }) => ({
  ok: true, disposition: 'change', reply: '', turn: 'patch', notUnderstood: [], unavailable: [],
  envelope: { contract: C, baseRevision: state.revision, assumptions: [],
    ops: [{ op: 'create', name: 'n', outputs: [{ tree: parseFormula('close > open').ast }] }] },
}))
const flush = async () => { await act(async () => { for (let i = 0; i < 6; i += 1) await Promise.resolve() }) }

async function sent(props) {
  const converse = spy()
  render(<ConverseBox sym="AAPL" tf="60" converse={converse} {...props} />)
  fireEvent.change(screen.getByLabelText(/^Describe it$|^Change it$/), { target: { value: 'a line over the closes' } })
  fireEvent.click(screen.getByTestId('converse-send'))
  await flush()
  expect(converse).toHaveBeenCalledTimes(1)
  const { gateCtx, state } = converse.mock.calls[0][0]
  cleanup()
  return converseBody({ message: 'x', state, gateCtx }).chart
}

beforeEach(() => { clearUserDefinitions() })
afterEach(() => { cleanup(); clearUserDefinitions() })

describe('the builder sheet\'s box sends the chart\'s session view', () => {
  it('a regular-hours chart sends regular; an extended one, and the default, send extended', async () => {
    expect(await sent({ settings: { extendedHoursShading: false } })).toEqual({ sym: 'AAPL', tf: '60', session: 'regular' })
    expect(await sent({ settings: { extendedHoursShading: true } })).toEqual({ sym: 'AAPL', tf: '60', session: 'extended' })
    expect(await sent({ settings: { indicatorInstances: [] } })).toEqual({ sym: 'AAPL', tf: '60', session: 'extended' })
  })

  it('(control) no chart settings: no view is sent, the door takes the chart default', async () => {
    expect(await sent({ settings: null })).toEqual({ sym: 'AAPL', tf: '60' })
    expect(await sent({})).toEqual({ sym: 'AAPL', tf: '60' })
  })
})
