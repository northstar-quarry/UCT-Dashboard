// ⭐⭐ (2026-12-10, picture round 2) THE PARTS A PICTURE BUILD LEFT FOR LATER ARE ONE TAP AWAY. The door offers them as
// one planned step (`next_step`: a label and the words it sends); the client keeps it on the script entry and the dock
// shows it as a button that sends those words as the next turn.
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, cleanup, fireEvent, act } from '@testing-library/react'
import * as registry from '../../engine/nativeRegistry'
import { mergeChartSettings } from '../../chartDefaults'
import IndicatorStudio from './IndicatorStudio'
import { modelTurn, initialConversationState } from '../authoring/authoringSession'
import { converseTurn, nextStepOf, NEXT_STEP_LIMITS } from '../authoring/converseClient'

const STEP = { label: 'Add the rest of the picture', message: 'Add the parts of the picture not drawn yet: swing labels (label).' }
const runs = { runs: true, attaches: true, state: 'runs', lane: 'host', headline: 'Runs on the chart', withheld: [], notes: [], errors: [] }
const PINE = '//@version=5\nindicator("Swings", overlay=true)\nplot(ta.ema(close, 20))\n'
const scriptAnswer = (extra = {}) => ({ ok: true, disposition: 'answer', reply: 'Swing levels.', turn: 'script', notUnderstood: [], unavailable: [],
  envelope: { contract: 'uct.authoring.patch/1', baseRevision: 0, ops: [], disposition: 'answer', reply: 'Swing levels.' },
  script: { name: 'Swings', pine: PINE, round: 0 }, ...extra })

afterEach(() => { cleanup(); registry.clearUserDefinitions() })

describe('a planned next step', () => {
  it('is read off the body only when well formed', () => {
    expect(nextStepOf({ next_step: { label: ' Add the rest ', message: 'Add  these\nparts.' } }))
      .toEqual({ nextStep: { label: 'Add the rest', message: 'Add these parts.' } })
    expect(nextStepOf({ next_step: { label: 'x' } })).toEqual({})
    expect(nextStepOf({ next_step: { label: '', message: 'm' } })).toEqual({})
    expect(nextStepOf({ next_step: { label: 'x', message: 'm'.repeat(NEXT_STEP_LIMITS.maxMessage + 1) } })).toEqual({})
    expect(nextStepOf({})).toEqual({})
  })

  it('comes through the door\'s reply as the server sent it', async () => {
    const body = { ...scriptAnswer(), script: { name: 'Swings', pine: PINE, round: 0 }, next_step: STEP }
    delete body.notUnderstood; delete body.unavailable
    const res = await converseTurn({ message: 'x', state: initialConversationState(), fetchImpl: async () => ({ ok: true, status: 200, json: async () => body }) })
    expect(res.nextStep).toEqual(STEP)
  })

  it('rides on the script entry of the turn that offered it, and only there', async () => {
    const state = initialConversationState()
    const withStep = await modelTurn(state, () => state, 'Recreate this', { converse: async () => scriptAnswer({ nextStep: STEP }), checkScript: async () => runs })
    expect(withStep.entries[0].nextStep).toEqual(STEP)
    const without = await modelTurn(state, () => state, 'Recreate this', { converse: async () => scriptAnswer(), checkScript: async () => runs })
    expect(without.entries[0].nextStep).toBeUndefined()
  })

  it('is a button in the dock that sends its words as the next turn', async () => {
    const calls = []
    const converse = vi.fn(async (args) => { calls.push(args); return calls.length === 1 ? scriptAnswer({ nextStep: STEP }) : scriptAnswer() })
    render(<IndicatorStudio settings={mergeChartSettings({})} onChange={() => {}} sym="AAPL" tf="D" onPreview={() => {}}
      onClose={() => {}} converse={converse} />)
    fireEvent.change(screen.getByTestId('create-indicator-input'), { target: { value: 'Recreate this' } })
    await act(async () => { fireEvent.click(screen.getByTestId('create-indicator-send')) })
    await act(async () => {})
    const take = await screen.findByTestId('create-indicator-planned-step-take', {}, { timeout: 8000 })
    expect(take.textContent).toBe(STEP.label)
    await act(async () => { fireEvent.click(take) })
    await act(async () => {})
    expect(calls).toHaveLength(2)
    expect(calls[1].message).toBe(STEP.message)
  })
})
