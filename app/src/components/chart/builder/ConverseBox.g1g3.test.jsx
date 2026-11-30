// G1 / G3 — the Create Indicator conversation takes a PICTURE of a chart and a SPOKEN request.
//
// G1: a picked screenshot rides with the next turn only (and that turn's one repair), the member's entry says a
//     picture went with it, and the box is clear of it afterwards; a file that cannot be read says so and sends nothing.
// G3: what the member said is TYPED into the box (shown, editable) and never sent by itself; Send sends the edited words.
// The dictation button is the app's own (`VoiceInputButton`), stubbed here so the test drives what it hands back.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, cleanup, fireEvent, act, waitFor } from '@testing-library/react'
import { parseFormula } from '../engine/ast/parse'
import { clearUserDefinitions } from '../engine/nativeRegistry'
import { _resetSessions, newKey } from './authoring/conversationSessions'

vi.mock('../../../pages/journal-2-0/components/VoiceInputButton', () => ({
  default: ({ onTranscript, disabled }) => (
    <button type="button" data-testid="voice-stub" disabled={disabled} onClick={() => onTranscript('mark pocket pivots')}>
      mic
    </button>
  ),
}))

import ConverseBox from './ConverseBox'

const C = 'uct.authoring.patch/1'
function stub() {
  return vi.fn(async ({ state }) => ({
    ok: true, disposition: 'change', reply: '', turn: 'patch', notUnderstood: [], unavailable: [],
    envelope: { contract: C, baseRevision: state.revision,
      ops: [{ op: 'create', name: 'EMA 21', outputs: [{ tree: parseFormula('ema(close, 21)').ast }] }],
      assumptions: [{ slot: 'value#1', text: '21, read from the picture' }] },
  }))
}
const flush = async () => { await act(async () => { for (let i = 0; i < 6; i += 1) await Promise.resolve() }) }
const input = () => screen.getByLabelText(/^Describe it$|^Change it$/)
const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

async function attach(file) {
  fireEvent.change(screen.getByTestId('converse-picture-input'), { target: { files: [file] } })
  await waitFor(() => expect(screen.queryByTestId('converse-picture') || screen.queryByTestId('converse-picture-note')).not.toBeNull())
}

beforeEach(() => { _resetSessions(); clearUserDefinitions() })
afterEach(() => { cleanup(); clearUserDefinitions() })

describe('G1 — a picture of a chart for one turn', () => {
  it('the picture is sent with the turn, named in the member entry, and cleared after', async () => {
    const converse = stub()
    render(<ConverseBox converse={converse} sessionKey={newKey('g1a')} />)
    await attach(new File([PNG_BYTES], 'tv-screenshot.png', { type: 'image/png' }))
    expect(screen.getByTestId('converse-picture').textContent).toContain('tv-screenshot.png')
    expect(screen.getByTestId('converse-picture-says').textContent).toMatch(/listed as an assumption/)
    fireEvent.change(input(), { target: { value: 'build this' } })
    fireEvent.click(screen.getByTestId('converse-send'))
    await flush()
    expect(converse).toHaveBeenCalledTimes(1)
    const sent = converse.mock.calls[0][0]
    expect(sent.message).toBe('build this')
    expect(sent.image).toMatchObject({ name: 'tv-screenshot.png', media_type: 'image/png' })
    expect(typeof sent.image.data).toBe('string')
    expect(atob(sent.image.data).charCodeAt(1)).toBe(0x50)
    expect(screen.getByTestId('converse-member-picture').textContent).toBe('Picture attached: tv-screenshot.png')
    // the readback lists the assumption the picture gave
    expect(screen.getByTestId('converse-transcript').textContent).toMatch(/Assumed/)
    // and the next turn goes without it
    expect(screen.queryByTestId('converse-picture')).toBeNull()
    fireEvent.change(input(), { target: { value: 'make it 50' } })
    fireEvent.click(screen.getByTestId('converse-send'))
    await flush()
    expect(converse.mock.calls[1][0].image).toBeUndefined()
  })

  it('Remove takes the picture off the turn', async () => {
    const converse = stub()
    render(<ConverseBox converse={converse} sessionKey={newKey('g1b')} />)
    await attach(new File([PNG_BYTES], 'a.png', { type: 'image/png' }))
    fireEvent.click(screen.getByTestId('converse-picture-remove'))
    fireEvent.change(input(), { target: { value: 'build this' } })
    fireEvent.click(screen.getByTestId('converse-send'))
    await flush()
    expect(converse.mock.calls[0][0].image).toBeUndefined()
    expect(screen.queryByTestId('converse-member-picture')).toBeNull()
  })

  it('a file the browser cannot read as a picture says so and sends nothing with the turn', async () => {
    const converse = stub()
    const Real = globalThis.FileReader
    globalThis.FileReader = class { readAsDataURL() { setTimeout(() => this.onerror && this.onerror(), 0) } }
    try {
      render(<ConverseBox converse={converse} sessionKey={newKey('g1c')} />)
      await attach(new File(['x'], 'broken.png', { type: 'image/png' }))
    } finally { globalThis.FileReader = Real }
    expect(screen.getByTestId('converse-picture-note').textContent).toBe('That file could not be read as a picture.')
    fireEvent.change(input(), { target: { value: 'build this' } })
    fireEvent.click(screen.getByTestId('converse-send'))
    await flush()
    expect(converse.mock.calls[0][0].image).toBeUndefined()
  })
})

describe('G3 — the request spoken, shown and editable before it is sent', () => {
  it('what was said is typed into the box and NOT sent by itself', async () => {
    const converse = stub()
    render(<ConverseBox converse={converse} sessionKey={newKey('g3a')} />)
    fireEvent.click(screen.getByTestId('voice-stub'))
    await flush()
    expect(input().value).toBe('mark pocket pivots')
    expect(converse).not.toHaveBeenCalled()
    // the member edits it, then sends the edited words
    fireEvent.change(input(), { target: { value: 'mark pocket pivots in green' } })
    fireEvent.click(screen.getByTestId('converse-send'))
    await flush()
    expect(converse).toHaveBeenCalledTimes(1)
    expect(converse.mock.calls[0][0].message).toBe('mark pocket pivots in green')
  })

  it('speech after typed words is added after them, never in place of them', async () => {
    render(<ConverseBox converse={stub()} sessionKey={newKey('g3b')} />)
    fireEvent.change(input(), { target: { value: 'on the daily,' } })
    fireEvent.click(screen.getByTestId('voice-stub'))
    await flush()
    expect(input().value).toBe('on the daily, mark pocket pivots')
  })
})
