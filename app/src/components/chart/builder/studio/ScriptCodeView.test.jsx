// app/src/components/chart/builder/studio/ScriptCodeView.test.jsx
//
// The Code tab of a JavaScript indicator, on its own: what it says while the member types, what Apply does with what
// the sandbox answers, and that the draft is the caller's. The editor chunk is not loaded here (`loadEditor` answers
// none), so the box is the textarea every member has until it arrives.
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import { render, screen, cleanup, fireEvent, act } from '@testing-library/react'
import { useState } from 'react'
import ScriptCodeView from './ScriptCodeView'
import { saveFile } from '../../../../lib/saveFile'

vi.mock('../../../../lib/saveFile', async (orig) => ({ ...(await orig()), saveFile: vi.fn(async () => 'download') }))
import { CODE_WORDS, JS_CHECK_MS, READ_NOTES_MS, READ_NOTES_TRIES, fileNameOf, notDrawnNote } from './scriptCodeWords'
import { NO_OUTPUTS_HINT } from '../editor/jsErrorHint'

const SOURCE = "indicator({ name: 'Stop', outputs: { s: { type: 'line' } }, compute(bar) { return { s: 1 } } })"
const NO_EDITOR = () => Promise.resolve(null)

// the dock's side of the bargain: it holds the draft, and an applied program becomes the `source`
function Harness({ check, apply, source = SOURCE, onDraftSeen, ...rest }) {
  const [draft, setDraft] = useState(null)
  const [src, setSrc] = useState(source)
  const applied = async (text) => { const r = await apply(text); if (r && r.ok) setSrc(text); return r }
  return <ScriptCodeView source={src} name="Stop line" check={check} apply={applied} draft={draft} loadEditor={NO_EDITOR}
    onDraft={(d) => { setDraft(d); onDraftSeen?.(d) }} {...rest} />
}
function mount(props = {}) {
  const check = props.check || vi.fn(async () => ({ ok: true }))
  const apply = props.apply || vi.fn(async () => ({ ok: true, changed: true }))
  const onDraftSeen = vi.fn()
  const view = render(<Harness {...props} check={check} apply={apply} onDraftSeen={onDraftSeen} />)
  return { check, apply, onDraftSeen, ...view }
}
const box = () => screen.getByTestId('create-indicator-js-code')
const status = () => screen.getByTestId('create-indicator-js-status')
const type = (text) => fireEvent.change(box(), { target: { value: text } })
const settle = async (ms = JS_CHECK_MS) => { await act(async () => { vi.advanceTimersByTime(ms) }); await act(async () => {}) }

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { cleanup(); vi.useRealTimers(); saveFile.mockClear() })

describe('before anything is typed', () => {
  it('shows the program, says it is the one on the chart, and has nothing to apply or discard', () => {
    const { check } = mount()
    expect(box().value).toBe(SOURCE)
    expect(status().textContent).toBe(CODE_WORDS.same)
    expect(status().getAttribute('data-state')).toBe('valid')
    expect(screen.getByTestId('create-indicator-js-apply').disabled).toBe(true)
    expect(screen.getByTestId('create-indicator-js-revert').disabled).toBe(true)
    expect(check).not.toHaveBeenCalled()
  })
  it('a program that never ran is said to have not run', () => {
    mount({ runs: false })
    expect(status().textContent).toBe(CODE_WORDS.broken)
    expect(status().getAttribute('data-state')).toBe('invalid')
  })
})

describe('while the member types', () => {
  it('the sandbox is asked once, after a pause, about the text as it stands', async () => {
    const { check } = mount()
    type(`${SOURCE} // a`)
    type(`${SOURCE} // ab`)
    expect(status().textContent).toBe(CODE_WORDS.checking)
    expect(check).not.toHaveBeenCalled()
    await settle(JS_CHECK_MS - 1)
    expect(check).not.toHaveBeenCalled()
    await settle(1)
    expect(check).toHaveBeenCalledTimes(1)
    expect(check).toHaveBeenCalledWith(`${SOURCE} // ab`)
    expect(status().textContent).toBe(CODE_WORDS.valid)
  })
  it('a refusal is said in the sandbox’s words, without the guard’s code', async () => {
    mount({ check: vi.fn(async () => ({ ok: false, error: 'script:runtime: ReferenceError: nope is not defined, line 1' })) })
    type(`${SOURCE} nope()`)
    await settle()
    expect(status().textContent).toBe('The chart cannot run this: ReferenceError: nope is not defined, line 1')
    expect(status().getAttribute('data-state')).toBe('invalid')
  })
  it('"not a function" names the call the lane does not have', async () => {
    const text = 'indicator({ compute(bar) { return { s: bar.ta.smaa("close", 5) } } })'
    mount({ check: vi.fn(async () => ({ ok: false, error: 'script:runtime: TypeError: not a function, line 1' })) })
    type(text)
    await settle()
    expect(status().textContent).toBe('The chart cannot run this: TypeError: not a function, line 1. bar.ta.smaa is not something a program can call. Did you mean bar.ta.sma?')
  })
  it('a program that runs with a slip in its declaration is valid, and the slip is listed', async () => {
    mount({ check: vi.fn(async () => ({ ok: true, notes: ['Output “x”: \'sparkle\' is not an output type, so it is drawn as a plain line.'] })) })
    type(`${SOURCE} // slip`)
    await settle()
    expect(status().getAttribute('data-state')).toBe('valid')
    expect(screen.getByTestId('create-indicator-js-notes').textContent).toContain('is not an output type')
    type(`${SOURCE} // slip fixed`)
    expect(screen.queryByTestId('create-indicator-js-notes')).toBeNull()
  })
  it('a field the bar does not hold is named, on the program as it stands and after an edit, never while it is being typed', async () => {
    const wrong = 'indicator({ outputs: { s: {} }, compute(bar) { return { s: bar.prevClose } } })'
    mount({ source: wrong, check: vi.fn(async () => ({ ok: true, notes: ['Another note.'] })) })
    expect(screen.getByTestId('create-indicator-js-notes').textContent).toContain('Did you mean bar.close[1]?')
    type(wrong.replace('prevClose', 'volum'))
    expect(screen.queryByTestId('create-indicator-js-notes')).toBeNull()
    await settle()
    expect([...screen.getByTestId('create-indicator-js-notes').children].map((n) => n.textContent)).toEqual(
      ['Another note.', 'Line 1: bar.volum is not something a bar holds, so it is always empty. Did you mean bar.volume?'])
    expect(status().getAttribute('data-state')).toBe('valid')                    // a note, never a refusal
  })
  it('⛔ an answer about text the member has since changed is dropped', async () => {
    let release
    const check = vi.fn(() => new Promise((r) => { release = r }))
    mount({ check })
    type(`${SOURCE} // old`)
    await settle()
    type(`${SOURCE} // new`)
    await act(async () => { release({ ok: false, error: 'script:syntax: stale' }) })
    expect(status().textContent).toBe(CODE_WORDS.checking)
  })
  it('typing the program back to what it was is no edit: the draft is dropped', async () => {
    const { onDraftSeen } = mount()
    type(`${SOURCE} //`)
    expect(onDraftSeen).toHaveBeenLastCalledWith(`${SOURCE} //`)
    type(SOURCE)
    expect(onDraftSeen).toHaveBeenLastCalledWith(null)
    expect(status().textContent).toBe(CODE_WORDS.same)
  })
  it('Discard puts the program back', () => {
    mount()
    type('something else')
    fireEvent.click(screen.getByTestId('create-indicator-js-revert'))
    expect(box().value).toBe(SOURCE)
    expect(screen.getByTestId('create-indicator-js-code-view').getAttribute('data-edited')).toBe('false')
  })
})

describe('Apply', () => {
  it('sends the text as it stands; applied, the draft is dropped and the member is told it is not saved yet', async () => {
    const onShowChat = vi.fn()
    const { apply, onDraftSeen } = mount({ onShowChat })
    type(`${SOURCE} // edit`)
    await act(async () => { fireEvent.click(screen.getByTestId('create-indicator-js-apply')) })
    expect(apply).toHaveBeenCalledWith(`${SOURCE} // edit`)
    expect(onDraftSeen).toHaveBeenLastCalledWith(null)
    expect(status().textContent).toContain(CODE_WORDS.applied)
    fireEvent.click(screen.getByTestId('create-indicator-js-show-chat'))
    expect(onShowChat).toHaveBeenCalledTimes(1)
  })
  it('⛔ refused, the text stays as typed and the sandbox’s words are said', async () => {
    const { onDraftSeen } = mount({ apply: vi.fn(async () => ({ ok: false, error: 'script:pane-empty: the price pane holds no drawn output' })) })
    type(`${SOURCE} // edit`)
    await act(async () => { fireEvent.click(screen.getByTestId('create-indicator-js-apply')) })
    expect(box().value).toBe(`${SOURCE} // edit`)
    expect(onDraftSeen).not.toHaveBeenLastCalledWith(null)
    expect(status().textContent).toBe('The chart cannot run this: the price pane holds no drawn output')
  })
  it('Ctrl+Enter applies; with nothing edited it does nothing', async () => {
    const { apply } = mount()
    await act(async () => { fireEvent.keyDown(box(), { key: 'Enter', ctrlKey: true }) })
    expect(apply).not.toHaveBeenCalled()
    type(`${SOURCE} // edit`)
    await act(async () => { fireEvent.keyDown(box(), { key: 'Enter', ctrlKey: true }) })
    expect(apply).toHaveBeenCalledTimes(1)
  })
  it('⛔ while the dock is busy (a turn in flight, a save) Apply is off', async () => {
    const { apply } = mount({ busy: true })
    type(`${SOURCE} // edit`)
    expect(screen.getByTestId('create-indicator-js-apply').disabled).toBe(true)
    await act(async () => { fireEvent.keyDown(box(), { key: 'Enter', metaKey: true }) })
    expect(apply).not.toHaveBeenCalled()
  })
  it('an apply the dock did not run is said in the dock’s own words, not as a program error', async () => {
    mount({ apply: vi.fn(async () => ({ ok: false, notRun: true, error: 'The conversation changed while this ran. Apply it again.' })) })
    type(`${SOURCE} // edit`)
    await act(async () => { fireEvent.click(screen.getByTestId('create-indicator-js-apply')) })
    expect(status().textContent).toBe('The conversation changed while this ran. Apply it again.')
    expect(box().value).toBe(`${SOURCE} // edit`)
  })
  it('an apply that throws is a refusal, never a crash', async () => {
    mount({ apply: vi.fn(async () => { throw new Error('boom') }) })
    type(`${SOURCE} // edit`)
    await act(async () => { fireEvent.click(screen.getByTestId('create-indicator-js-apply')) })
    expect(status().textContent).toBe('The chart cannot run this: boom')
  })
})

describe('the program as a file', () => {
  it('is named for the indicator', () => {
    expect(fileNameOf('RS Line (vs. SPY)')).toBe('rs-line-vs-spy.js')
    expect(fileNameOf('')).toBe('indicator.js')
    expect(fileNameOf('***')).toBe('indicator.js')
  })
  it('Copy offers the text as typed', () => {
    mount()
    expect(screen.getByTestId('create-indicator-js-copy').textContent).toBe('Copy code')
  })
  it('Download hands the text AS TYPED to the app’s one download door, named for the indicator', async () => {
    mount()
    type(`${SOURCE} // mine`)
    await act(async () => { fireEvent.click(screen.getByTestId('create-indicator-js-download')) })
    expect(saveFile).toHaveBeenCalledTimes(1)
    const [blob, filename] = saveFile.mock.calls[0]
    expect(filename).toBe('stop-line.js')
    expect(await blob.text()).toBe(`${SOURCE} // mine`)
    expect(screen.queryByTestId('create-indicator-js-download-problem')).toBeNull()
  })
  it('a download the app refuses is said, in its words', async () => {
    saveFile.mockRejectedValueOnce(new Error('This file is too large to save in the app.'))
    mount()
    await act(async () => { fireEvent.click(screen.getByTestId('create-indicator-js-download')) })
    expect(screen.getByTestId('create-indicator-js-download-problem').textContent).toBe('This file is too large to save in the app.')
  })
})

describe('the editor', () => {
  it('takes the textarea’s place once it has loaded, with the js dialect and the same text', async () => {
    vi.useRealTimers()
    const Fake = ({ value, dialect, testId, onChange }) => <input data-testid={testId} data-dialect={dialect} value={value} onChange={(e) => onChange(e.target.value)} />
    render(<ScriptCodeView source={SOURCE} check={async () => ({ ok: true })} apply={async () => ({ ok: true })} onDraft={() => {}} loadEditor={() => Promise.resolve(Fake)} />)
    const ed = await screen.findByTestId('create-indicator-js-editor')
    expect(ed.getAttribute('data-dialect')).toBe('js')
    expect(ed.value).toBe(SOURCE)
    expect(screen.queryByTestId('create-indicator-js-code')).toBeNull()
  })
})

// ⭐ (2026-12-28) WHAT THE CHART COULD NOT HAND THE PROGRAM IT DRAWS is said under the status, without opening anything
describe('the reads the chart could not give the program on it', () => {
  const WHY = 'SCR:SHORT_FLOAT_PCT on SPY holds no values yet: the archive holds no session with this column for SPY. It reads empty here.'
  const notes = () => screen.queryByTestId('create-indicator-js-read-notes')
  const ask = async () => { await act(async () => { vi.advanceTimersByTime(READ_NOTES_MS) }); await act(async () => {}) }

  it('⭐ THE CASE: a read with no data is named, with its reason, while the text is the program on the chart', async () => {
    const readNotes = vi.fn(async () => ({ pending: false, notes: [WHY] }))
    mount({ readNotes })
    expect(notes()).toBeNull()
    await ask()
    expect(readNotes).toHaveBeenCalledWith(SOURCE)
    expect(notes().textContent).toBe(WHY)
  })

  it('a read still on its way is asked again, and said once it settles', async () => {
    let n = 0
    const readNotes = vi.fn(async () => (++n < 3 ? { pending: true, notes: [] } : { pending: false, notes: [WHY] }))
    mount({ readNotes })
    await ask()
    await ask()
    expect(notes()).toBeNull()
    await ask()
    expect(readNotes).toHaveBeenCalledTimes(3)
    expect(notes().textContent).toBe(WHY)
  })

  it('it stops asking: a read that never settles is asked a bounded number of times and nothing is said', async () => {
    const readNotes = vi.fn(async () => ({ pending: true, notes: [] }))
    mount({ readNotes })
    for (let i = 0; i < READ_NOTES_TRIES + 5; i += 1) await ask()
    expect(readNotes).toHaveBeenCalledTimes(READ_NOTES_TRIES)
    expect(notes()).toBeNull()
  })

  it('⛔ it is about the program ON the chart: hidden while the text is edited, asked again of the program applied', async () => {
    const next = SOURCE.replace('s: 1', 's: 2')
    const readNotes = vi.fn(async (source) => ({ pending: false, notes: source === SOURCE ? [WHY] : [] }))
    mount({ readNotes })
    await ask()
    expect(notes().textContent).toBe(WHY)
    type(next)
    await settle()
    expect(notes()).toBeNull()
    await act(async () => { fireEvent.click(screen.getByTestId('create-indicator-js-apply')) })
    await ask()
    expect(readNotes).toHaveBeenLastCalledWith(next)
    expect(notes()).toBeNull()
  })

  it('⛔ CONTROL: nothing to say, nothing shown; no reader handed, nothing asked; a reader that throws says nothing', async () => {
    const quiet = vi.fn(async () => ({ pending: false, notes: [] }))
    mount({ readNotes: quiet })
    await ask()
    expect(quiet).toHaveBeenCalledTimes(1)
    expect(notes()).toBeNull()
    cleanup()
    mount()
    await ask()
    expect(notes()).toBeNull()
    cleanup()
    mount({ readNotes: vi.fn(async () => { throw new Error('gone') }) })
    await ask()
    expect(notes()).toBeNull()
  })
})

// ⭐ (2026-12-29) THE STATUS NEVER SAYS "DRAWN" OVER A PANE THE CHART LEFT EMPTY. ⚰️ A program reading 60-minute bars on a
// daily chart: "Applied. It is drawn on your chart now." and nothing under the chart's candles, with no reason given.
describe('a program the chart ran and did not draw', () => {
  const STOP = notDrawnNote('not drawn: it reads the 60-minute timeframe, and this chart\'s bars are a day or longer')
  const WHY = 'SCR:SHORT_FLOAT_PCT on SPY holds no values yet. It reads empty here.'
  const notes = () => screen.queryByTestId('create-indicator-js-read-notes')
  const ask = async () => { await act(async () => { vi.advanceTimersByTime(READ_NOTES_MS) }); await act(async () => {}) }
  const next = SOURCE.replace('s: 1', 's: 2')

  it('⭐ THE CASE: after Apply the status says it is not drawn, in the warning state, with the reason below', async () => {
    const readNotes = vi.fn(async (source) => ({ pending: false, notes: source === next ? [STOP] : [], notDrawn: source === next }))
    mount({ readNotes })
    type(next)
    await settle()
    await act(async () => { fireEvent.click(screen.getByTestId('create-indicator-js-apply')) })
    expect(status().textContent).toContain(CODE_WORDS.applied)                    // until the chart has answered
    await ask()
    expect(status().textContent).toContain(CODE_WORDS.appliedNotDrawn)
    expect(status().textContent).not.toContain('It is drawn on your chart now')
    expect(status().getAttribute('data-state')).toBe('invalid')
    expect(notes().textContent).toBe(STOP)
  })

  it('the program already on the chart, opened here: the status says the same of it', async () => {
    mount({ readNotes: vi.fn(async () => ({ pending: false, notes: [STOP], notDrawn: true })) })
    expect(status().textContent).toBe(CODE_WORDS.same)
    await ask()
    expect(status().textContent).toBe(CODE_WORDS.sameNotDrawn)
    expect(status().getAttribute('data-state')).toBe('invalid')
  })

  it('⛔ CONTROLS: an empty read is not "not drawn"; a program that did not run keeps its own words', async () => {
    const view = mount({ readNotes: vi.fn(async () => ({ pending: false, notes: [WHY] })) })
    await ask()
    expect(notes().textContent).toBe(WHY)
    expect(status().textContent).toBe(CODE_WORDS.same)
    expect(status().getAttribute('data-state')).toBe('valid')
    view.unmount()
    mount({ runs: false, readNotes: vi.fn(async () => ({ pending: false, notes: [STOP], notDrawn: true })) })
    await ask()
    expect(status().textContent).toBe(CODE_WORDS.broken)
  })

  it('⛔ while the text is being edited the status is about the text, never the chart', async () => {
    mount({ readNotes: vi.fn(async () => ({ pending: false, notes: [STOP], notDrawn: true })) })
    await ask()
    type(next)
    await settle()
    expect(status().textContent).toBe(CODE_WORDS.valid)
    expect(notes()).toBeNull()
  })

  it('the two sentences say where the reason is, and neither says "drawn on your chart now"', () => {
    for (const words of [CODE_WORDS.appliedNotDrawn, CODE_WORDS.sameNotDrawn]) {
      expect(words).toContain('this chart does not draw it: the reason is below')
      expect(words).not.toContain('drawn on your chart now')
    }
    expect(CODE_WORDS.appliedNotDrawn).toContain('It is not saved until you save it in Chat.')
  })
})

// ⭐ (2026-12-29) a refusal with one known fix says the fix, after the sandbox's own words
describe('the next step is said with the refusal', () => {
  it('a program that only draws: the status names the output it still needs', async () => {
    mount({ check: vi.fn(async () => ({ ok: false, error: 'the program declares no outputs' })) })
    type(SOURCE.replace("outputs: { s: { type: 'line' } }, ", ''))
    await settle()
    expect(status().textContent).toBe(`The chart cannot run this: the program declares no outputs. ${NO_OUTPUTS_HINT}`)
    expect(status().getAttribute('data-state')).toBe('invalid')
  })
  it('a read the chart refuses is said without its internal code', async () => {
    mount({ check: vi.fn(async () => ({ ok: false, error: 'other-symbol:fan-out: This indicator reads 13 other symbols, and one indicator may read at most 12' })) })
    type(`${SOURCE} `)
    await settle()
    expect(status().textContent).toBe('The chart cannot run this: This indicator reads 13 other symbols, and one indicator may read at most 12')
  })
  it('⛔ CONTROL: an error with no known fix is the sandbox\'s words alone', async () => {
    mount({ check: vi.fn(async () => ({ ok: false, error: 'script:runtime: ReferenceError: y is not defined, line 1' })) })
    type(`${SOURCE} `)
    await settle()
    expect(status().textContent).toBe('The chart cannot run this: ReferenceError: y is not defined, line 1')
  })
})

