// ⭐⭐ (2026-12-10) THE STUDIO DOCK SENDS A PICTURE THROUGH THE CONVERSATION. Its "From a screenshot" opened the separate
// picture reader (formula candidates only), so a picture asked from the dock never reached the script lanes. Now a picture
// attached in the dock (or picked from "From a screenshot") rides with that turn's converse call, and its repairs, through
// the same door as the words; it is cleared after the turn. The picture is a few synthetic bytes made here.
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, cleanup, fireEvent, act, waitFor } from '@testing-library/react'
import * as registry from '../../engine/nativeRegistry'
import { mergeChartSettings } from '../../chartDefaults'
import IndicatorStudio, { PICTURE_ONLY_WORDS } from './IndicatorStudio'
import { modelTurn } from '../authoring/authoringSession'
import { initialConversationState } from '../authoring/authoringSession'

const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4])
const pngFile = () => new File([PNG_BYTES], 'my-chart.png', { type: 'image/png' })
const ANSWER = { ok: true, disposition: 'answer', turn: 'patch', notUnderstood: [], unavailable: [], reply: 'It is a ribbon.',
  envelope: { contract: 'uct.authoring.patch/1', baseRevision: 0, disposition: 'answer', ops: [] } }

function mount(extra = {}) {
  const calls = []
  const converse = vi.fn(async (args) => { calls.push(args); return ANSWER })
  render(<IndicatorStudio settings={mergeChartSettings({})} onChange={() => {}} sym="AAPL" tf="D" onPreview={() => {}}
    onClose={() => {}} converse={converse} {...extra} />)
  return { calls, converse }
}

async function attach(input) {
  await act(async () => { fireEvent.change(input, { target: { files: [pngFile()] } }) })
  await waitFor(() => expect(screen.getByTestId('create-indicator-picture').textContent).toMatch(/my-chart\.png/))
}

afterEach(() => { cleanup(); registry.clearUserDefinitions() })

describe('a picture in the Studio dock', () => {
  it('rides with the turn to the conversation door, then the dock is clear of it', async () => {
    const { calls } = mount()
    await attach(screen.getByTestId('create-indicator-picture-input'))
    fireEvent.change(screen.getByTestId('create-indicator-input'), { target: { value: 'build this' } })
    await act(async () => { fireEvent.click(screen.getByTestId('create-indicator-send')) })
    await act(async () => {})
    expect(calls).toHaveLength(1)
    expect(calls[0].message).toBe('build this')
    expect(calls[0].image).toMatchObject({ media_type: 'image/png', name: 'my-chart.png' })
    expect(typeof calls[0].image.data).toBe('string')
    expect(screen.getByTestId('create-indicator-member-picture').textContent).toMatch(/my-chart\.png/)
    expect(screen.queryByTestId('create-indicator-picture')).toBeNull()
    // the next turn carries no picture
    fireEvent.change(screen.getByTestId('create-indicator-input'), { target: { value: 'thanks' } })
    await act(async () => { fireEvent.click(screen.getByTestId('create-indicator-send')) })
    await act(async () => {})
    expect(calls[1].image).toBeUndefined()
  })

  it('a picture with no words is sent with words of its own', async () => {
    const { calls } = mount()
    await attach(screen.getByTestId('create-indicator-picture-input'))
    expect(screen.getByTestId('create-indicator-send').disabled).toBe(false)
    await act(async () => { fireEvent.click(screen.getByTestId('create-indicator-send')) })
    await act(async () => {})
    expect(calls[0].message).toBe(PICTURE_ONLY_WORDS)
    expect(calls[0].image).toBeTruthy()
  })

  it('"From a screenshot" opens the dock\'s own picker, never the separate picture reader', async () => {
    const onOpenBuilder = vi.fn()
    mount({ onOpenBuilder, onOpenLibrary: () => {} })
    const input = screen.getByTestId('create-indicator-picture-input')
    const clicked = vi.spyOn(input, 'click')
    fireEvent.click(screen.getByTestId('create-indicator-more'))
    fireEvent.click(screen.getByTestId('create-indicator-from-screenshot'))
    expect(clicked).toHaveBeenCalledTimes(1)
    expect(onOpenBuilder).not.toHaveBeenCalled()
  })
})

describe('modelTurn carries the picture to every call of the turn', () => {
  it('the first call and a script repair both carry it; a turn without one sends none', async () => {
    const image = { name: 'p.png', media_type: 'image/png', data: 'AAAA' }
    const seen = []
    let n = 0
    const converse = async (args) => {
      seen.push(args)
      n += 1
      return n === 1
        ? { ok: true, disposition: 'answer', turn: 'js', reply: 'Zones.', script: { name: 'Zones', source: 'nope(' },
          envelope: { contract: 'uct.authoring.patch/1', baseRevision: 0, disposition: 'answer', ops: [] } }
        : ANSWER
    }
    const before = initialConversationState()
    await modelTurn(before, () => before, 'build this', { converse, image })
    expect(seen.length).toBeGreaterThanOrEqual(2)
    expect(seen.every((a) => a.image === image)).toBe(true)
    expect(seen[1].scriptRefusal).toBeTruthy()
    seen.length = 0
    n = 1
    await modelTurn(before, () => before, 'build this', { converse })
    expect(seen[0].image).toBeUndefined()
  })
})
