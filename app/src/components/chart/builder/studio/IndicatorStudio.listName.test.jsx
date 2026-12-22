// The list a saved indicator goes to has one name. The studio called it "My Indicators"; Chart Settings, the full-list
// message and every other door call it "Your indicators" (member-experience audit 2026-12-21, item 25).
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, cleanup, fireEvent, act } from '@testing-library/react'
import * as registry from '../../engine/nativeRegistry'
import { mergeChartSettings } from '../../chartDefaults'

vi.mock('../inspect/markCompute', () => {
  const compute = (def, bars) => ({ outputs: (def.plots || []).map((p) => ({ key: p.key, values: bars.map(() => 0) })) })
  return { useMarkCompute: () => compute, loadMarkCompute: async () => compute, markComputeNow: () => compute }
})

import IndicatorStudio from './IndicatorStudio'

const BUILD = {
  ok: true, disposition: 'change', turn: 'patch', notUnderstood: [], unavailable: [], reply: 'Built it: marks a close above the prior high.',
  envelope: { contract: 'uct.authoring.patch/1', baseRevision: 0, disposition: 'change', assumptions: [],
    ops: [{ op: 'create', name: 'Close above', placement: 'price', primary: 'x', outputs: [{ key: 'x', label: 'Close above', tree: {
      type: 'op', name: '>', args: [{ type: 'series', name: 'close' }, { type: 'offset', value: 1, args: [{ type: 'series', name: 'high' }] }] } }] }] },
}
const bars = () => Array.from({ length: 60 }, (_, i) => ({ time: `2025-01-${String((i % 28) + 1).padStart(2, '0')}`, open: 10, high: 11, low: 9, close: 10, volume: 1 }))
async function built(extra = {}) {
  render(<IndicatorStudio settings={mergeChartSettings({})} onChange={() => {}} sym="AAPL" tf="D" onPreview={() => {}} onClose={() => {}}
    converse={vi.fn(async ({ state }) => ({ ...BUILD, envelope: { ...BUILD.envelope, baseRevision: state ? state.revision : 0 } }))}
    engineChart={{ bars: bars(), ctx: { sym: 'AAPL', tf: 'D' }, bindings: () => [] }} {...extra} />)
  fireEvent.change(screen.getByTestId('create-indicator-input'), { target: { value: 'close above the prior high' } })
  await act(async () => { fireEvent.click(screen.getByTestId('create-indicator-send')) })
  await act(async () => {})
}

afterEach(() => { cleanup(); registry.clearUserDefinitions() })

describe('the studio names the list as the rest of the product does', () => {
  it('the save-without-adding button', async () => {
    await built()
    expect(screen.getByTestId('create-indicator-save-only').textContent).toBe('Save to Your indicators')
  })
  it('the note where no chart can be changed', async () => {
    await built({ onChange: null })
    expect(screen.getByTestId('create-indicator-no-chart').textContent).toBe('No chart can be changed from here, so it can be saved to Your indicators but not added.')
  })
  it('nowhere in the studio is the list called by its old name', async () => {
    await built()
    expect(document.body.textContent).not.toMatch(/My Indicators/i)
  })
})
