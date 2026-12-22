// The start screen shows the range of what Create Indicator makes, each one tap from started (member-experience audit
// 2026-12-21, item 18), and a pasted script stays in the conversation instead of being moved to another window (item 13).
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, cleanup, fireEvent, act, within } from '@testing-library/react'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import * as registry from '../../engine/nativeRegistry'
import { mergeChartSettings } from '../../chartDefaults'
import { RANGE_EXAMPLES, RANGE_LABEL, PASTE_SCRIPT_HINT } from './rangeExamples'
import { EXAMPLE_IDEAS, GOALS } from './goals'
import { CONVERSE_LIMITS } from '../authoring/converseClient'
import { resetScriptLaneForTests, SCRIPT_LANE_PATH } from './scriptLane'
import StartRange from './StartRange'
import IndicatorStudio, { STUDIO_HINT } from './IndicatorStudio'

vi.mock('../inspect/markCompute', () => {
  const compute = () => ({ outputs: [] })
  return { useMarkCompute: () => compute, loadMarkCompute: async () => compute, markComputeNow: () => compute }
})

const PASTE = '//@version=5\nindicator("Twenty", overlay=true)\nlen = input.int(20, "Length")\nma = ta.sma(close, len)\nplot(ma, "Average")\n'
const ANSWER = { ok: true, disposition: 'answer', turn: 'patch', notUnderstood: [], unavailable: [], reply: 'Noted.',
  envelope: { contract: 'uct.authoring.patch/1', baseRevision: 0, disposition: 'answer', ops: [] } }
const OPENED = { ok: true, disposition: 'answer', turn: 'script', notUnderstood: [], unavailable: [],
  reply: 'This is your Pine script, opened as you pasted it.', script: { pine: PASTE, name: 'Twenty', round: 0 } }

function bars(n = 60) {
  const out = []
  const d = new Date('2025-01-01T00:00:00Z')
  for (let i = 0; i < n; i += 1) { out.push({ time: d.toISOString().slice(0, 10), open: 10, high: 11, low: 9, close: 10, volume: 1 }); d.setUTCDate(d.getUTCDate() + 1) }
  return out
}
function mount(extra = {}) {
  const sent = []
  const converse = vi.fn(async (args) => { sent.push(args); return ANSWER })
  render(
    <IndicatorStudio settings={mergeChartSettings({})} onChange={() => {}} sym="AAPL" tf="D" onPreview={() => {}} onClose={() => {}}
      converse={converse} engineChart={{ bars: bars(), ctx: { sym: 'AAPL', tf: 'D' }, bindings: () => [] }} {...extra} />,
  )
  return { sent, converse }
}
const box = () => screen.getByTestId('create-indicator-input')
async function type(text) {
  fireEvent.change(box(), { target: { value: text } })
  await act(async () => {})                           // the lane read for a paste settles
}
async function say(text) {
  await type(text)
  await act(async () => { fireEvent.click(screen.getByTestId('create-indicator-send')) })
  await act(async () => {})
}
function laneAnswers(open) {
  const fetchFn = vi.fn(async (url) => (String(url).includes(SCRIPT_LANE_PATH)
    ? (open === 'fails' ? { ok: false, json: async () => ({}) } : { ok: true, json: async () => ({ open }) })
    : { ok: true, json: async () => ({}) }))
  vi.stubGlobal('fetch', fetchFn)
  return fetchFn
}

afterEach(() => { cleanup(); registry.clearUserDefinitions(); vi.unstubAllGlobals(); resetScriptLaneForTests(); window.sessionStorage.clear() })

describe('the range on the start screen', () => {
  const rows = () => screen.getAllByTestId('create-indicator-range-example')

  it('one example of each kind of thing it makes, under its own label, below the ideas that were there', () => {
    mount()
    const intro = screen.getByTestId('create-indicator-intro')
    const range = within(intro).getByTestId('create-indicator-range')
    expect(range.firstChild.textContent).toBe(RANGE_LABEL)
    expect(rows().map((r) => r.firstChild.textContent)).toEqual(['Lines', 'Markers', 'A zone', 'A table', 'An alert', 'A script you have', 'A picture'])
    // CONTROL what was there stays as it was
    expect(within(intro).getAllByTestId('create-indicator-goal-tile')).toHaveLength(GOALS.length)
    expect(within(intro).getAllByTestId('create-indicator-example').map((b) => b.textContent)).toEqual([...EXAMPLE_IDEAS])
    expect(intro.textContent).toContain('Or try an idea')
  })

  it.each(RANGE_EXAMPLES.filter((ex) => ex.ask).map((ex) => [ex.id, ex.ask]))('one tap on "%s" sends its words exactly', async (id, ask) => {
    const { sent } = mount()
    await act(async () => { fireEvent.click(rows().find((r) => r.getAttribute('data-range') === id)) })
    await act(async () => {})
    expect(sent.map((a) => a.message)).toEqual([ask])
    expect(screen.queryByTestId('create-indicator-range')).toBeNull()          // the conversation has started
  })

  it('"A script you have" puts the cursor in the box and the box says what to do; nothing is sent', async () => {
    const { sent } = mount()
    expect(box().getAttribute('placeholder')).toBe(STUDIO_HINT.fresh)
    box().blur()
    fireEvent.click(rows().find((r) => r.getAttribute('data-range') === 'script'))
    expect(document.activeElement).toBe(box())
    expect(box().getAttribute('placeholder')).toBe(PASTE_SCRIPT_HINT)
    expect(sent).toHaveLength(0)
  })

  it('"A picture" opens the picture picker; nothing is sent', () => {
    const { sent } = mount()
    const clicked = vi.spyOn(screen.getByTestId('create-indicator-picture-input'), 'click')
    fireEvent.click(rows().find((r) => r.getAttribute('data-range') === 'picture'))
    expect(clicked).toHaveBeenCalledTimes(1)
    expect(sent).toHaveLength(0)
  })

  it('the words are a trader\'s: no indicator names, no other product\'s name, each short enough to send', () => {
    const ids = RANGE_EXAMPLES.map((ex) => ex.id)
    expect(new Set(ids).size).toBe(ids.length)
    for (const ex of RANGE_EXAMPLES) {
      const text = `${ex.kind} ${ex.ask || ex.line}`
      expect(text).not.toMatch(/\b(EMA|SMA|RSI|MACD|VWAP|ATR|Bollinger|Pine|TradingView|Deepvue|thinkScript)\b/i)
      expect(text).not.toMatch(/[\u{1F300}-\u{1FAFF}\u2600-\u27BF]/u)
      expect(!!ex.ask !== !!ex.action).toBe(true)                               // words to send, or a door: never both
      if (ex.ask) expect(ex.ask.length).toBeLessThanOrEqual(CONVERSE_LIMITS.maxMessage)
      else expect(ex.line).toBeTruthy()
    }
  })

  it('a row whose door this window was not given is not offered', () => {
    render(<StartRange onAsk={() => {}} />)
    expect(rows().map((r) => r.getAttribute('data-action'))).toEqual(['ask', 'ask', 'ask', 'ask', 'ask'])
    cleanup()
    const { container } = render(<StartRange />)
    expect(container.textContent).toBe('')
  })

  it('each row is a full tap target on the touch tier, and stacks on a phone-width conversation', () => {
    const css = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'StartRange.module.css'), 'utf8')
    const at = (px) => [...css.matchAll(/@media \(max-width: (\d+)px\) \{([\s\S]*?)\n\}/g)].filter((m) => px <= Number(m[1])).map((m) => m[2]).join('\n')
    // 390 and 820 are inside the touch tier; 1200 is not
    for (const w of [390, 820]) expect(at(w)).toMatch(/\.row \{[^}]*min-height: var\(--tap-min, 44px\)/)
    expect(at(1200)).toBe('')
    // only the phone width drops to one column (the kind above its words)
    expect(at(390)).toMatch(/\.row \{[^}]*grid-template-columns: minmax\(0, 1fr\)/)
    expect(at(820)).not.toMatch(/grid-template-columns/)
    expect(/\.row \{([^}]*)\}/.exec(css)[1]).toMatch(/grid-template-columns: 7\.5em minmax\(0, 1fr\)/)
  })
})

describe('a pasted script stays in the conversation', () => {
  it('it is sent whole to the door, the answer is shown here, and the editor opens only when asked', async () => {
    laneAnswers(true)
    const onOpenScript = vi.fn()
    const converse = vi.fn(async () => OPENED)
    mount({ converse, onOpenScript })
    await say(PASTE)
    expect(converse).toHaveBeenCalledTimes(1)
    expect(converse.mock.calls[0][0].message).toBe(PASTE.trim())
    expect(onOpenScript).not.toHaveBeenCalled()
    const card = await screen.findByTestId('create-indicator-script')
    expect(card.textContent).toContain('This is your Pine script, opened as you pasted it.')
    expect(screen.getByTestId('create-indicator-log').textContent).toContain('indicator("Twenty", overlay=true)')   // the member's own message
    // the technical editor is the second door: one press on the answer
    fireEvent.click(screen.getByTestId('create-indicator-open-script'))
    expect(onOpenScript).toHaveBeenCalledWith({ pine: PASTE })
  })

  it('the next message changes the pasted script by asking', async () => {
    laneAnswers(true)
    const converse = vi.fn(async () => OPENED)
    mount({ converse, onOpenScript: () => {} })
    await say(PASTE)
    await say('make the line thicker')
    expect(converse.mock.calls[1][0].message).toBe('make the line thicker')
    expect(converse.mock.calls[1][0].script).toEqual({ lane: 'pine', source: PASTE, name: 'Twenty' })
  })

  it('a paste that comes with an instruction reaches the door with its words', async () => {
    laneAnswers(true)
    const onOpenScript = vi.fn()
    const { sent } = mount({ onOpenScript })
    await say(`This never fires. Why? Fix it:\n${PASTE}`)
    expect(sent).toHaveLength(1)
    expect(sent[0].message.startsWith('This never fires. Why? Fix it:')).toBe(true)
    expect(onOpenScript).not.toHaveBeenCalled()
  })

  it('an account whose lane could not be read is sent to the door, which answers for itself', async () => {
    laneAnswers('fails')
    const onOpenScript = vi.fn()
    const { sent } = mount({ onOpenScript })
    await say(PASTE)
    expect(sent).toHaveLength(1)
    expect(onOpenScript).not.toHaveBeenCalled()
  })

  it('CONTROL an account the door says cannot take a script by asking still gets the importer, and nothing is sent', async () => {
    const fetchFn = laneAnswers(false)
    const onOpenScript = vi.fn()
    const { sent } = mount({ onOpenScript })
    await say(PASTE)
    expect(fetchFn).toHaveBeenCalledWith(SCRIPT_LANE_PATH, expect.objectContaining({ credentials: 'include' }))
    expect(onOpenScript).toHaveBeenCalledWith({ pine: PASTE.trim() })
    expect(sent).toHaveLength(0)
    expect(box().value).toBe('')
  })

  it('CONTROL plain words never ask about the lane', async () => {
    const fetchFn = laneAnswers(false)
    const { sent } = mount({ onOpenScript: () => {} })
    await say('mark the breakouts')
    expect(sent.map((a) => a.message)).toEqual(['mark the breakouts'])
    expect(fetchFn).not.toHaveBeenCalledWith(SCRIPT_LANE_PATH, expect.anything())
  })

  it('CONTROL the importer is still under "More ways"', () => {
    const onOpenBuilder = vi.fn()
    mount({ onOpenBuilder, onOpenScript: () => {} })
    fireEvent.click(screen.getByTestId('create-indicator-more'))
    fireEvent.click(within(screen.getByTestId('create-indicator-doors')).getByText('Import a TradingView script'))
    expect(onOpenBuilder).toHaveBeenCalledWith('pine')
  })
})
