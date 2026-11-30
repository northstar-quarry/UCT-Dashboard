// M1 PR2a — THE SCREEN-TAG CENSUS (design §2(b), §7): every rewriter that BUILDS new ops from plan ops keeps their steps.
// Generated tagged ops go through the real rewriters; every input step must be covered by an output op (its tag or `also`).
// Plus an AST census of the five known constructors: each passes its built op through inheritStep (a spread already copies the
// Symbol). Off, no op carries a tag and inheritStep is the identity.
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { registerBuiltins } from '../../builtins'
import { makeBoard } from '../../__fixtures__/board'
import { screenChartGrid, sideBySideScreen } from '../../multiChart'
import { expandOps } from '../../compose'
import { pinStep } from '../../stepIdentity'
import { canonicalIndicatorAdds } from '../../capabilities/indicatorEdits'
import { screenModelOps } from '../../capabilities/indicatorAuthoring'
import { STEP_TAG } from '../types'
import { inheritStep, stepsOfTag } from '../inherit'
import { parse, walk } from './census'

registerBuiltins()
const AGENT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const tag = (op, step, row = 'r1') => { op[STEP_TAG] = Object.freeze({ row, step }); return op }
const covered = (outOps) => new Set(outOps.flatMap(stepsOfTag))
const chart = (id, x) => ({ id, type: 'chart', x, y: 0, w: 12, h: 20, color: 'N', opts: {} })

describe('inheritStep', () => {
  it('identity with no tag (off); one step → that tag; several → the first plus `also`; never overwrites a tag', () => {
    const a = { action: 'x' }
    expect(inheritStep(a, [{ action: 'y' }])).toBe(a)
    expect(Object.getOwnPropertySymbols(a)).toEqual([])
    const b = inheritStep({ action: 'g' }, [tag({ action: 'p' }, 's2'), tag({ action: 'q' }, 's2')])
    expect(b[STEP_TAG]).toEqual({ row: 'r1', step: 's2' })
    const c = inheritStep({ action: 'g' }, [tag({ action: 'p' }, 's1'), tag({ action: 'q' }, 's3'), tag({ action: 'q' }, 's1')])
    expect(stepsOfTag(c)).toEqual(['s1', 's3'])
    const d = tag({ action: 'k' }, 's9')
    expect(inheritStep(d, [tag({ action: 'p' }, 's1')])[STEP_TAG].step).toBe('s9')
    expect(JSON.stringify(c)).toBe('{"action":"g"}')                 // never on the wire
  })
})

describe('the rewriters, fed generated tagged ops: every input step stays covered', () => {
  for (const n of [2, 3, 4]) {
    it(`expandOps (widget.addCharts of ${n} symbols, one step each request)`, () => {
      const syms = ['SPY', 'QQQ', 'NVDA', 'TSLA'].slice(0, n)
      const ops = [tag({ action: 'widget.addCharts', target: 'workspace', args: { symbols: syms, timeframe: null, chart_type: null, exact: null } }, 's1')]
      const r = expandOps(ops)
      expect(r.ok).toBe(true)
      expect(r.expanded).toBe(true)
      expect(r.ops.every(o => stepsOfTag(o).includes('s1'))).toBe(true)
    })
  }
  it('screenChartGrid: four create + symbol pairs from FOUR steps → ONE grid op that carries all four', () => {
    const board = makeBoard([chart('c', 0)], { 'N:c': 'BRCB' })
    const syms = ['NVDA', 'AMD', 'AVGO', 'MU']
    const ops = [
      ...syms.map((_, i) => tag({ action: 'widget.add', target: 'workspace', args: { type: 'chart', as: `n${i}` } }, `s${i + 1}`)),
      ...syms.map((s, i) => tag({ action: 'chart.setSymbol', target: `n${i}`, args: { symbol: s } }, `s${i + 1}`)),
    ]
    const text = 'set me up with four equally sized charts for NVDA AMD AVGO and MU'
    const pre = typeof screenModelOps === 'function' ? screenModelOps(board.host, ops, text, { surface: 'charts' }).ops || ops : ops
    const g = screenChartGrid(pre, text, board.host)
    expect(g.corrected).toBe(true)
    expect(g.ops).toHaveLength(1)
    expect([...covered(g.ops)].sort()).toEqual(['s1', 's2', 's3', 's4'])
  })
  it('sideBySideScreen: a re-symbol "side by side" becomes the add beside it, keeping the step', () => {
    const board = makeBoard([chart('c', 0)], { 'N:c': 'NVDA' })
    const ops = [tag({ action: 'chart.setSymbol', target: 'c', args: { symbol: 'TSLA' } }, 's1')]
    const r = sideBySideScreen(ops, 'show TSLA side by side with NVDA', board.host)
    const out = r?.ops || r?.ask?.options?.add || []
    expect(out.length).toBeGreaterThan(0)
    expect([...covered(out)]).toEqual(['s1'])
  })
  it('canonicalIndicatorAdds: a named indicator rewritten to its catalog id keeps its step', () => {
    const ops = [tag({ action: 'indicator.add', target: 'e1', args: { defId: 'EMA 20', inputs: null } }, 's3'), tag({ action: 'chart.setTimeframe', target: 'c', args: { timeframe: 'W' } }, 's1')]
    const out = canonicalIndicatorAdds(ops)
    expect(out[0].args.defId).not.toBe('EMA 20')                    // it WAS rewritten (a new object)
    expect(out.map(stepsOfTag)).toEqual([['s3'], ['s1']])
  })
  it('pinStep: a pinned op keeps its step (spread + inheritStep)', () => {
    const op = tag({ action: 'chart.setTimeframe', target: 'c', args: { timeframe: 'W' } }, 's2')
    expect(stepsOfTag(pinStep(op, makeBoard([chart('c', 0)], { 'N:c': 'SPY' }).host))).toEqual(['s2'])
  })
})

// AST: each of the five known constructors routes its built op through inheritStep (a new constructor needs a line here)
const CONSTRUCTORS = [
  ['multiChart.js', 'screenGridOnly'], ['multiChart.js', 'sideBySideScreen'], ['compose.js', 'expandOps'],
  ['stepIdentity.js', 'pinStep'], ['useAgent.js', 'landDeferred'],
  ['capabilities/indicatorEdits.js', 'canonicalIndicatorAdds'],     // (NL corpus 11-29) its rewritten indicator.add ops
]
describe('AST: the known constructors call inheritStep', () => {
  for (const [file, fn] of CONSTRUCTORS) {
    it(`${file} · ${fn}`, () => {
      const ast = parse(fs.readFileSync(path.join(AGENT, file), 'utf8').replace(/\r\n/g, '\n'))
      let node = null
      walk(ast, (n) => { if ((n.type === 'FunctionDeclaration' && n.id?.name === fn)) node = n })
      expect(node, `${fn} not found`).toBeTruthy()
      let calls = 0
      walk(node, (n) => { if (n.type === 'CallExpression' && n.callee.type === 'Identifier' && n.callee.name === 'inheritStep') calls += 1 })
      expect(calls).toBeGreaterThan(0)
    })
  }
})
