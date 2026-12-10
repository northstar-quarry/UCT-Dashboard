// ⭐⭐ (2026-12-09, plan D2) BIG IDEAS BUILT IN PARTS, AUTO-CONTINUED. A script build that left buildable parts for the
// next turn (`deferred`) is followed by one edit turn asking for them, through the same `send` path (the working script
// carried), at most twice per member message; past that "Add the rest" is offered as one tap. Never after Stop, a
// refusal or an error, and never when the follow-up defers the very same parts again. Each rule has its CONTROL.
import { describe, it, expect, vi, afterEach } from 'vitest'
import { renderHook, act, cleanup, render, screen, fireEvent } from '@testing-library/react'
import { answerOfBody, deferredOf } from '../authoring/converseClient'

// The engine's check is not what is under test here: `modelTurn` is the real pipeline's seam, stubbed to ask the door
// (the hook's own `converse`) and say a Pine build that runs when the door answered with one.
vi.mock('../authoring/authoringSession', async (importOriginal) => {
  const real = await importOriginal()
  return {
    ...real,
    modelTurn: async (before, current, words, opts = {}) => {
      const res = await opts.converse({ message: words, state: before, script: opts.script || null, signal: opts.signal })
      if (opts.signal && opts.signal.aborted) {
        return { ok: false, state: null, changed: false, stopped: true, outcome: 'stopped', entries: [{ role: 'uct', kind: 'stopped', lines: ['Stopped.'] }] }
      }
      if (res && res.ok && res.turn === 'script') {
        return { ok: res.runs !== false, state: null, changed: false, script: true, outcome: 'answer',
          entries: [{ role: 'uct', kind: 'script', lines: [res.reply], script: { pine: res.script.pine, name: res.script.name } }] }
      }
      return { ok: false, state: null, changed: false, outcome: 'refused', entries: [{ role: 'uct', kind: 'refusal', lines: ['No.'] }] }
    },
  }
})

const { default: useIndicatorConversation, continuationOf, restMessageOf, MAX_AUTO_CONTINUES } = await import('./useIndicatorConversation')
const { AddTheRest, ThinkingSteps } = await import('./IndicatorStudio')

afterEach(() => cleanup())

const PINE = (n) => `//@version=5\nindicator("Stages ${n}")\nplot(close)\n`
const built = (n, deferred, extra = {}) => ({ ok: true, turn: 'script', disposition: 'answer', reply: `Built part ${n}.`,
  envelope: {}, notUnderstood: [], unavailable: [], script: { pine: PINE(n), name: `Stages ${n}` },
  ...(deferred ? { deferred } : {}), ...extra })

/** A door that answers from a list, and remembers what it was asked. */
function door(answers) {
  const asked = []
  const converse = vi.fn(async (args) => {
    asked.push({ message: args.message, script: args.script || null })
    const next = answers.shift()
    return typeof next === 'function' ? next(args) : next
  })
  return { converse, asked }
}

async function dock(answers) {
  const d = door(answers)
  const h = renderHook(() => useIndicatorConversation({ sym: 'AAPL', tf: 'D', converse: d.converse }))
  return { h, ...d }
}

describe('the client carries the deferred parts', () => {
  it('answerOfBody keeps a script answer\'s deferred parts, cleaned', () => {
    const body = { ok: true, turn: 'script', disposition: 'answer', reply: 'x', envelope: {}, script: { pine: PINE(1), name: 'a' },
      deferred: ['the stage table.', '  exit\nmarkers ', 7, 'x'.repeat(300), 'e', 'f'] }
    expect(answerOfBody(body).deferred).toEqual(['the stage table', 'exit markers', 'x'.repeat(140)])   // four read, as the server reads them
    expect(deferredOf({ turn: 'script', deferred: ['the table', 'The table.'] })).toEqual({ deferred: ['the table'] })
  })
  it('a JS answer carries them too', () => {
    expect(deferredOf({ turn: 'js', deferred: ['a growth table'] })).toEqual({ deferred: ['a growth table'] })
  })
  it('CONTROL: none, an empty list, a formula turn or a refusal carry nothing', () => {
    const base = { ok: true, turn: 'script', disposition: 'answer', reply: 'x', envelope: {}, script: { pine: PINE(1), name: 'a' } }
    expect('deferred' in answerOfBody(base)).toBe(false)
    expect('deferred' in answerOfBody({ ...base, deferred: [] })).toBe(false)
    expect('deferred' in answerOfBody({ ...base, turn: 'formula', deferred: ['a'] })).toBe(false)
    expect('deferred' in answerOfBody({ ok: false, gate: 'x', deferred: ['a'] })).toBe(false)
  })
})

describe('the rules, pure', () => {
  const out = { ok: true, script: true }
  const res = built(1, ['the table'])
  it('a built script with deferred parts continues, and offers once the budget is spent', () => {
    expect(continuationOf({ out, res })).toEqual({ kind: 'auto', parts: ['the table'] })
    expect(continuationOf({ out, res, autoCount: MAX_AUTO_CONTINUES })).toEqual({ kind: 'offer', parts: ['the table'] })
    expect(restMessageOf(['a', 'b'])).toBe('Also add: a; b.')
  })
  it('never after Stop, a refusal, an error, or the same list again', () => {
    expect(continuationOf({ out: { ok: false, script: true }, res })).toBe(null)
    expect(continuationOf({ out: { ok: false, stopped: true }, res })).toBe(null)
    expect(continuationOf({ out, res: { ok: false, gate: 'internal:error', deferred: ['x'] } })).toBe(null)
    expect(continuationOf({ out: { ok: true }, res })).toBe(null)                 // not a script turn
    expect(continuationOf({ out, res, lastAsked: ['The table'] })).toBe(null)
    expect(continuationOf({ out, res: built(1) })).toBe(null)
  })
})

describe('the dock continues by itself', () => {
  it('continues ONCE with the parts, carrying the script it just built', async () => {
    const { h, asked } = await dock([built(1, ['the stage table', 'exit markers']), built(2)])
    await act(async () => { await h.result.current.send('Build a 3-stage breakout tracker') })
    expect(asked.map((a) => a.message)).toEqual(['Build a 3-stage breakout tracker', 'Also add: the stage table; exit markers.'])
    expect(asked[1].script && asked[1].script.source).toBe(PINE(1))
    const members = h.result.current.transcript.filter((t) => t.role === 'member')
    expect(members[1]).toMatchObject({ text: 'Also add: the stage table; exit markers.', auto: true })
    expect(h.result.current.busy).toBe(false)
    expect(h.result.current.rest).toBe(null)
  })

  it('CONTROL: a build with nothing deferred sends one turn', async () => {
    const { h, asked } = await dock([built(1)])
    await act(async () => { await h.result.current.send('Plot the 20 EMA') })
    expect(asked).toHaveLength(1)
  })

  it('stops at two, then offers "Add the rest" as one tap', async () => {
    const { h, asked } = await dock([built(1, ['a']), built(2, ['b']), built(3, ['c']), built(4)])
    await act(async () => { await h.result.current.send('Build it all') })
    expect(asked.map((a) => a.message)).toEqual(['Build it all', 'Also add: a.', 'Also add: b.'])
    expect(h.result.current.rest).toEqual(['c'])
    await act(async () => { await h.result.current.addRest() })
    expect(asked[3].message).toBe('Also add: c.')
    expect(h.result.current.rest).toBe(null)
  })

  it('the count resets on the member\'s next own message', async () => {
    const { h, asked } = await dock([built(1, ['a']), built(2, ['b']), built(3, ['c']), built(4, ['d']), built(5)])
    await act(async () => { await h.result.current.send('Build it all') })
    expect(h.result.current.rest).toEqual(['c'])
    await act(async () => { await h.result.current.send('Make it blue') })
    expect(h.result.current.rest).toBe(null)
    expect(asked.map((a) => a.message).slice(3)).toEqual(['Make it blue', 'Also add: d.'])
  })

  it('no loop: a follow-up that defers the same list again is not continued', async () => {
    const { h, asked } = await dock([built(1, ['the table']), built(2, ['the table']), built(3)])
    await act(async () => { await h.result.current.send('Build it') })
    expect(asked).toHaveLength(2)
    expect(h.result.current.rest).toBe(null)
  })

  it('CONTROL: a follow-up that defers a DIFFERENT list is continued', async () => {
    const { h, asked } = await dock([built(1, ['the table']), built(2, ['the labels']), built(3)])
    await act(async () => { await h.result.current.send('Build it') })
    expect(asked).toHaveLength(3)
  })

  it('never after Stop (the stopped turn is never read)', async () => {
    let release
    const held = () => new Promise((r) => { release = () => r(built(1, ['the table'])) })
    const { h, asked } = await dock([held, built(2)])
    let sent
    await act(async () => { sent = h.result.current.send('Build it') })
    await act(async () => { h.result.current.stop(); release(); await sent })
    expect(asked).toHaveLength(1)
    expect(h.result.current.rest).toBe(null)
  })

  it('never after a refusal or an error', async () => {
    const refused = await dock([{ ok: false, gate: 'unsupported:js-declined', reason: 'No.', deferred: ['x'] }, built(2)])
    await act(async () => { await refused.h.result.current.send('Build it') })
    expect(refused.asked).toHaveLength(1)
    const failed = await dock([built(1, ['the table'], { runs: false }), built(2)])   // the engine refused the build
    await act(async () => { await failed.h.result.current.send('Build it') })
    expect(failed.asked).toHaveLength(1)
  })
})

describe('the dock shows it', () => {
  it('says what it is adding while it continues', () => {
    render(<ThinkingSteps onStop={() => {}} continuing={['the stage table', 'exit markers']} />)
    expect(screen.getByTestId('create-indicator-adding-rest').textContent).toBe('Adding the rest: the stage table; exit markers')
  })
  it('CONTROL: an ordinary turn says nothing about the rest', () => {
    render(<ThinkingSteps onStop={() => {}} />)
    expect(screen.queryByTestId('create-indicator-adding-rest')).toBe(null)
  })
  it('"Add the rest" is one labelled button that works from the keyboard', () => {
    const onAdd = vi.fn()
    render(<AddTheRest parts={['the table']} onAdd={onAdd} />)
    const btn = screen.getByRole('button', { name: 'Add the rest: the table' })
    btn.focus()
    expect(document.activeElement).toBe(btn)
    fireEvent.click(btn)            // Enter / Space on a native <button> is a click
    expect(onAdd).toHaveBeenCalledTimes(1)
  })
  it('CONTROL: nothing to add shows nothing', () => {
    const { container } = render(<AddTheRest parts={null} onAdd={() => {}} />)
    expect(container.innerHTML).toBe('')
  })
})
