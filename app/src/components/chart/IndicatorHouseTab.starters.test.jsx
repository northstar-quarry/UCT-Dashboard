// ─── ⭐ THE STARTER LIBRARY IN THE UCT TAB (A2, 2026-11-29) ──────────────────────────────────────────────────────────
//
// The owner's twenty starter asks (`houseIndicators.json` → `starters`): each published entry shows its name, its THEME
// (read off the ask) and its one-line summary, is addable to a chart as the member's own ordinary definition, carries
// badges the linter computed (never a claimed "Non-repainting"), and draws, on the chart's own lane, what the
// independent reference says it should on real bars (`tests/fixtures/house/starter_reference_values.json`, recomputed by
// `tests/test_house_starter_library.py`).
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, cleanup, fireEvent, act } from '@testing-library/react'
import fs from 'node:fs'
import path from 'node:path'
import HOUSE from './house/houseIndicators.json'
import IndicatorHouseTab, { withStarterThemes, houseMatches, loadHouseSet } from './IndicatorHouseTab'
import * as registry from './engine/nativeRegistry'
import { proofOf } from './engine/proofBadges'
import { computeHeadless } from './engine/headlessCompute'
import { applyPatch } from './builder/authoring/applyPatch'

const REPO = path.resolve(process.cwd(), '..')
const REAL = JSON.parse(fs.readFileSync(path.join(REPO, 'tests/fixtures/house/starter_real_bars.json'), 'utf8'))
const REF = JSON.parse(fs.readFileSync(path.join(REPO, 'tests/fixtures/house/starter_reference_values.json'), 'utf8'))
const styles = new Proxy({}, { get: (_t, k) => String(k) })
const flush = async () => { await act(async () => {}) }
const ITEMS = withStarterThemes(HOUSE)
const STARTERS = ITEMS.filter((i) => i.starter)
const bySlug = (slug) => ITEMS.find((i) => i.slug === slug)

afterEach(() => { cleanup(); registry.clearUserDefinitions(); vi.restoreAllMocks() })

describe('the starter library in the UCT tab', () => {
  it('every published starter has its theme from the ask, and only an asked id carries one', () => {
    const asks = new Map(HOUSE.starters.asks.map((a) => [a.id, a]))
    expect(STARTERS.length).toBe(18)
    for (const it of STARTERS) {
      expect(asks.has(it.starter), it.slug).toBe(true)
      expect(it.theme).toBe(asks.get(it.starter).theme)
    }
    expect(ITEMS.filter((i) => !i.starter).every((i) => i.theme === undefined)).toBe(true)
    const refused = new Set(HOUSE.starters.refused.map((r) => r.id))
    expect(STARTERS.some((i) => refused.has(i.starter))).toBe(false)
  })

  it('the tab shows each starter with its name, theme and summary; a search reaches it by theme', async () => {
    render(<IndicatorHouseTab styles={styles} load={async () => ITEMS} />)
    await flush()
    expect(screen.getAllByTestId('house-entry')).toHaveLength(ITEMS.length)
    expect(screen.getAllByTestId('house-theme')).toHaveLength(STARTERS.length)
    const row = screen.getAllByTestId('house-entry').find((r) => r.dataset.slug === 'swing_anchored_vwaps')
    expect(row).toHaveTextContent('Swing High/Low AVWAPs')
    expect(row).toHaveTextContent('vwap')
    expect(row).toHaveTextContent(bySlug('swing_anchored_vwaps').summary)
    expect(ITEMS.filter((i) => houseMatches(i, 'vwap')).map((i) => i.starter).sort()).toEqual(['L11', 'L12'])
    // words only a theme holds: no name or summary says "market health" or "stops"
    expect(ITEMS.filter((i) => houseMatches(i, 'market health')).map((i) => i.starter).sort()).toEqual(['L01', 'L02'])
    expect(ITEMS.filter((i) => houseMatches(i, 'stops')).map((i) => i.starter)).toEqual(['L07'])
  })

  it('the loader the tab uses attaches the themes', async () => {
    const all = await loadHouseSet()
    expect(all.find((i) => i.slug === 'trailing_stop_21_ema').theme).toBe('stops')
  })

  it.each(STARTERS.map((i) => [i.starter, i.slug]))('%s %s: Add to chart saves an ordinary, valid copy under a fresh id', async (_id, slug) => {
    const item = bySlug(slug)
    const save = vi.fn(async (def) => ({ ok: true, row: { def_id: def.id } }))
    const onPutOnChart = vi.fn(() => true)
    render(<IndicatorHouseTab styles={styles} load={async () => [item]} save={save} isOnOffer={() => true} onPutOnChart={onPutOnChart} />)
    await flush()
    await act(async () => { fireEvent.click(screen.getByTestId('house-install')) })
    await flush()
    expect(save).toHaveBeenCalledTimes(1)
    const [doc] = save.mock.calls[0]
    expect(doc.id).toMatch(/^u_[0-9a-f]{12}$/)
    expect(doc.compute).toEqual(item.definition.compute)
    expect(registry.validateUserDefinitions([doc]).errors).toEqual([])
    expect(onPutOnChart).toHaveBeenCalledWith(doc.id)
  })
})

describe('the badges are computed, and honest', () => {
  // the linter's answer for each starter, as published; a change here is a change in what the member is told
  const NOT_CHECKED_PIT = new Set(['trailing_stop_21_ema'])  // the freshness reader cannot read a running value (`self`)
  it.each(STARTERS.map((i) => [i.starter, i.slug]))('%s %s', (_id, slug) => {
    const p = proofOf(bySlug(slug).definition)
    expect(p.repaint.mode).toBe('non-repainting')
    expect(p.pointInTime.state).toBe(NOT_CHECKED_PIT.has(slug) ? 'not-checked' : 'yes')
    expect(p.verdict.kind).toBe('computed-from-uct')
  })

  it('CONTROL: the swing VWAPs as first built (anchored on the pivot bar itself) read as repainting', () => {
    // the production assistant's build: `vwapAnchor(hlc3, !na(pivothigh(high, 10, 10)), volume)` restarts ON the pivot
    // bar, which is known only 10 bars later. Published instead: anchored from the bar that confirms it.
    const S = (name) => ({ type: 'series', name })
    const num = (value) => ({ type: 'num', value })
    const hlc3 = { type: 'op', name: '/', args: [{ type: 'op', name: '+', args: [{ type: 'op', name: '+', args: [S('high'), S('low')] }, S('close')] }, num(3)] }
    const pivot = { type: 'op', name: '!', args: [{ type: 'call', name: 'na', args: [{ type: 'call', name: 'pivothigh', args: [S('high'), num(10), num(10)] }] }] }
    const r = applyPatch(null, { contract: 'uct.authoring.patch/1', baseRevision: 0, assumptions: [], ops: [{ op: 'create', name: 'x', placement: 'price',
      outputs: [{ key: 'v', label: 'v', tree: { type: 'call', name: 'vwapAnchor', args: [hlc3, pivot, S('volume')] } }] }] }, { gateCtx: { tf: 'D', symbol: 'AAPL' } })
    expect(r.status).toBe('applied')
    const p = proofOf(r.definition)
    expect(p.repaint.mode).not.toBe('non-repainting')
    expect(p.pointInTime.state).toBe('no')
  })
})

describe("the chart's own lane draws what the independent reference says, on real bars", () => {
  const nv = REAL.bars.NVDA
  const opts = { tf: 'D', otherBars: () => REAL.bars.SPY }
  const SMOOTHED = new Set(['rsEma', 'ext', 'ema21', 'ema10', 'slow', 'fast'])
  it.each(STARTERS.map((i) => [i.starter, i.slug]))('%s %s', (_id, slug) => {
    // every output, the hidden ones too (a paint or a table reads them): `computeHeadless` lists only what is drawn
    const def = bySlug(slug).definition
    const out = computeHeadless({ ...def, plots: def.plots.map((p) => ({ ...p, hidden: false })) }, nv, opts)
    expect(out.refusal).toBeUndefined()
    const want = REF.values[slug]
    let compared = 0
    for (const o of out.outputs) {
      if (!want[o.key]) continue
      const got = o.values.slice(-REF.tail)
      want[o.key].forEach((w, i) => {
        const g = got[i]
        const known = Number.isFinite(g)
        expect(known, `${slug}.${o.key} at ${nv[nv.length - REF.tail + i].t}: ${g} vs ${w}`).toBe(w !== null)
        if (!known || w === null) return
        const slack = SMOOTHED.has(o.key) ? 5e-4 : 0
        expect(Math.abs(g - w) <= 1e-6 * Math.max(1, Math.abs(w)) + slack * Math.max(1, Math.abs(w)), `${slug}.${o.key} at ${nv[nv.length - REF.tail + i].t}: ${g} vs ${w}`).toBe(true)
        compared += 1
      })
    }
    expect(compared).toBeGreaterThan(0)
  })
})
