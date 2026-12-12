// (2026-12-12) A STEPPED LINE TAKES A COLOUR BY BAR, as a line does: two of six scripts the door refused in one test round
// were whole builds with `barColor: true` on a step (a stop that turns, a grade). Through the sandbox and the plots.
import { describe, it, expect, beforeAll } from 'vitest'
import fs from 'fs'
import path from 'path'
import { loadSandbox, runScript } from './jsLane/jsSandbox.js'
import { definitionFromScript } from '../builder/authoring/jsScriptAnswer.js'
import { validateDefinition } from './defSchema'

const ROOT = path.resolve(globalThis.process.cwd(), '..')
const BARS = JSON.parse(fs.readFileSync(path.join(ROOT, 'tests/fixtures/js_drawings_parity.json'), 'utf8')).bars
let Q
beforeAll(async () => { Q = await loadSandbox() })
const src = (type) => `indicator({ pane: 'price', outputs: { stop: { type: '${type}', color: '#26a69a', barColor: true, style: 'dotted', width: 3 } },
  compute(bar) { return { stop: { value: bar.low, color: bar.close > bar.open ? '#26a69a' : '#ef5350' } } } })`

describe('a step coloured bar by bar', () => {
  it('draws the same values and colours as the line, in steps, and its stored definition is valid', () => {
    const step = runScript(Q, src('step'), { bars: BARS })
    const line = runScript(Q, src('line'), { bars: BARS })
    expect(step.ok !== false, JSON.stringify(step.error || step.refusal || null)).toBe(true)
    expect(step.columns).toEqual(line.columns)
    expect(new Set(Array.from(step.columns.stop__color)).size).toBe(2)
    const def = definitionFromScript({ source: src('step') }, step.meta, { id: 'u_jsstepcol01' })
    expect(validateDefinition(def).errors || []).toEqual([])
    const own = definitionFromScript({ source: src('line') }, line.meta, { id: 'u_jsstepcol01' }).plots[0]
    expect(def.plots[0]).toEqual({ ...own, style: 'stepline' })
    expect(def.plots[0].colorMode).toBe('column:stop__color')
    expect(def.plots[1]).toMatchObject({ key: 'stop__color', hidden: true })
  })

  it('an output with no line of its own still refuses, by name', () => {
    const r = runScript(Q, src('area'), { bars: BARS })
    expect(r.ok).toBe(false)
    expect(JSON.stringify(r)).toContain('colours a line, a step or a histogram bar by bar; this output is a area')
  })
})
