// ⭐⭐ (2026-12-16, JS capability: chart patterns) bar.ta.chartPatterns: double tops and bottoms, head and shoulders, triangles
// and wedges read off confirmed swings. Each case is a price path built from waypoints, so every swing, line and breakout
// bar below is worked out by hand in the comments.
import { describe, it, expect, beforeAll } from 'vitest'
import { loadSandbox, runScript } from './jsLane/jsSandbox.js'
import './jsLane/install.js'

let Q
beforeAll(async () => { Q = await loadSandbox() })

/** Bars whose closes run in straight lines through `[[index, price], ...]`; each bar's high and low are 0.1 either side of
 *  its close, so a turn in the closes is a swing high or low at that same bar (a swing's price is the close + or - 0.1). */
const path = (way) => {
  const closes = []
  for (let k = 0; k < way.length - 1; k++) {
    const [i0, p0] = way[k], [i1, p1] = way[k + 1]
    for (let i = i0; i < i1; i++) closes[i] = p0 + (p1 - p0) * (i - i0) / (i1 - i0)
  }
  closes[way[way.length - 1][0]] = way[way.length - 1][1]
  return closes.map((c, i) => ({ t: 1700000000 + i * 86400, o: c, h: c + 0.1, l: c - 0.1, c, v: 1000 }))
}
const mirror = (way) => way.map(([i, p]) => [i, 200 - p])

// what the helper said on each bar, as number columns (a kind is its place in KINDS, from 1)
const KINDS = ['double-top', 'double-bottom', 'head-shoulders', 'inverse-head-shoulders', 'ascending-triangle', 'descending-triangle',
  'symmetrical-triangle', 'rising-wedge', 'falling-wedge']
const COLS = ['f1', 'f2', 'ck', 'dir', 'cbar', 'tgt', 'pts', 'neck', 'nl', 'last', 'n']
const SRC = (args = '2, 2') => `indicator({ pane: 'own', outputs: { ${COLS.map((k) => `${k}: { type: 'value' }`).join(', ')} }, compute(bar) {
  const K = ${JSON.stringify(KINDS)}
  const p = bar.ta.chartPatterns(${args}), f = p.forming, c = p.confirmed[0]
  return { f1: f[0] ? K.indexOf(f[0].kind) + 1 : 0, f2: f[1] ? K.indexOf(f[1].kind) + 1 : 0, ck: c ? K.indexOf(c.kind) + 1 : 0,
    dir: c ? (c.dir === 'up' ? 1 : -1) : 0, cbar: c ? c.bar : -1, tgt: c ? c.target : -1,
    pts: c ? c.points.reduce((a, q) => a * 100 + q.index, 0) : -1, neck: f[0] && f[0].neckline !== null ? f[0].neckline : -1,
    nl: f[0] ? f[0].lines.length : 0, last: p.last ? K.indexOf(p.last.kind) + 1 : 0, n: p.confirmed.length } } })`
const r3 = (v) => Math.round(v * 1000) / 1000
const said = (bars, args) => {
  const r = runScript(Q, SRC(args), { bars })
  const v = (k, i) => r.columns[k][i]
  return {
    n: Array.from(r.columns.n),
    at: (i) => ({
      forming: [v('f1', i), v('f2', i)].filter((x) => x > 0).map((x) => KINDS[x - 1]),
      confirmed: v('ck', i) > 0 ? [[KINDS[v('ck', i) - 1], v('dir', i) > 0 ? 'up' : 'down', v('cbar', i), r3(v('tgt', i)), String(v('pts', i)).replace(/(\d)(?=(\d\d)+$)/g, '$1,')]] : [],
      last: v('last', i) > 0 ? KINDS[v('last', i) - 1] : null,
      lines: v('f1', i) > 0 ? [v('nl', i)] : [],
      neck: v('neck', i) >= 0 ? [r3(v('neck', i))] : [],
    }),
  }
}

// swings (left 2, right 2): low 90 at 4, high 110 at 12, low 100 at 18, high 110.5 at 24, then down
const DOUBLE_TOP = [[0, 95], [4, 90], [12, 110], [18, 100], [24, 110.5], [34, 92]]
// low 90 at 4, left shoulder 105 at 10, low 98 at 15, head 112 at 22, low 98.5 at 28, right shoulder 105.5 at 34, then down
const HEAD_SHOULDERS = [[0, 92], [4, 90], [10, 105], [15, 98], [22, 112], [28, 98.5], [34, 105.5], [44, 90]]
// highs 110 at 5, 106 at 17, 102 at 29 (one line) and lows 90 at 11, 94 at 23; a dip to 98 at 32, then up through the top line
const SYMMETRICAL = [[0, 100], [5, 110], [11, 90], [17, 106], [23, 94], [29, 102], [32, 98], [36, 114]]
// lows 90 at 5, 96 at 17, 102 at 29 (one line) under highs 110 at 11 and 110.3 at 23; then up through the flat top
const ASCENDING = [[0, 100], [5, 90], [11, 110], [17, 96], [23, 110.3], [29, 102], [35, 118]]
// higher highs and higher lows in step: a channel, 5% a leg
const CHANNEL = [[0, 95], [4, 90], [10, 100], [16, 95], [22, 105], [28, 100], [34, 110], [40, 105], [46, 115]]

describe('bar.ta.chartPatterns', () => {
  it('⭐ DOUBLE TOP: forming when the second top is known (bar 26), confirmed by the first close under the dip (bar 30)', () => {
    const s = said(path(DOUBLE_TOP))
    expect(s.at(25).forming).toEqual([])
    expect(s.at(26).forming).toEqual(['double-top'])
    expect(s.at(26).neck).toEqual([99.9])                  // the dip's low
    expect(s.at(29).confirmed).toEqual([])                 // close 101.25: still above the dip's 99.9
    // close 99.4 < 99.9; the target is the dip less the pattern's height: 99.9 - (110.6 - 99.9)
    expect(s.at(30).confirmed).toEqual([['double-top', 'down', 30, 89.2, '12,18,24']])
    expect(s.at(30).forming).toEqual([])
    expect(s.at(33).last).toBe('double-top')
    expect(s.n.filter((v) => v > 0)).toHaveLength(1)       // said once, on the bar it completes
  })
  it('DOUBLE BOTTOM is its mirror, confirmed up', () => {
    const s = said(path(mirror(DOUBLE_TOP)))
    expect(s.at(26).forming).toEqual(['double-bottom'])
    expect(s.at(30).confirmed).toEqual([['double-bottom', 'up', 30, 110.8, '12,18,24']])     // 100.1 + (100.1 - 89.4)
  })
  it('⭐ HEAD AND SHOULDERS: the neckline runs through the two lows, and the close under it confirms (bar 39)', () => {
    const s = said(path(HEAD_SHOULDERS))
    expect(s.at(35).forming).toEqual([])
    expect(s.at(36).forming).toEqual(['head-shoulders'])
    expect(s.at(38).confirmed).toEqual([])                 // close 99.3 above the neckline's 98.785
    const neck = (t) => 97.9 + 0.5 / 13 * (t - 15)         // through the lows 97.9 at 15 and 98.4 at 28
    const target = Math.round((neck(39) - (112.1 - neck(22))) * 1000) / 1000
    expect(s.at(39).confirmed).toEqual([['head-shoulders', 'down', 39, target, '10,15,22,28,34']])
    // the two lows 98 and 98.5 under a head never read as a double bottom: price came from below
    for (let i = 0; i < 44; i++) expect(s.at(i).forming).not.toContain('double-bottom')
  })
  it('INVERSE HEAD AND SHOULDERS is its mirror, confirmed up', () => {
    const s = said(path(mirror(HEAD_SHOULDERS)))
    expect(s.at(36).forming).toEqual(['inverse-head-shoulders'])
    expect(s.at(39).confirmed[0].slice(0, 3)).toEqual(['inverse-head-shoulders', 'up', 39])
  })
  it('⭐ SYMMETRICAL TRIANGLE: five swings on two closing lines; a close over the top line confirms it up', () => {
    const s = said(path(SYMMETRICAL))
    expect(s.at(30).forming).toEqual([])
    expect(s.at(31).forming).toEqual(['symmetrical-triangle'])
    expect(s.at(31).lines).toEqual([2])
    expect(s.at(31).neck).toEqual([])
    expect(s.at(32).confirmed).toEqual([])                 // the dip's close, 98, is above the bottom line's 96.9
    // bar 33 closes 102 over the top line (110.1 less a third a bar from bar 5 = 100.767); target = that + the opening height 22.2
    expect(s.at(33).confirmed).toEqual([['symmetrical-triangle', 'up', 33, Math.round((110.1 - 28 / 3 + 22.2) * 1000) / 1000, '5,11,17,23,29']])
  })
  it('ASCENDING TRIANGLE: flat highs over rising lows; a failed double top may stand beside it until the breakout', () => {
    const s = said(path(ASCENDING))
    expect(s.at(25).forming).toEqual(['double-top'])                        // two tops at 110 and 110.3: true so far
    expect(s.at(31).forming).toEqual(['double-top', 'ascending-triangle'])
    expect(s.at(32).confirmed).toEqual([])                                  // close 110 under the top line
    expect(s.at(33).confirmed.map((c) => c.slice(0, 3))).toEqual([['ascending-triangle', 'up', 33]])
    expect(s.at(33).forming).toEqual([])                                    // the close over both tops ends the double top
  })
  it('DESCENDING TRIANGLE and the two WEDGES are named by their slopes', () => {
    expect(said(path(mirror(ASCENDING))).at(33).confirmed.map((c) => c.slice(0, 3))).toEqual([['descending-triangle', 'down', 33]])
    // rising wedge: lows 90 at 5, 98 at 17, 106 at 29 (one line, 2/3 a bar) under highs 104 at 11 and 108 at 23 (1/3 a bar):
    // both rise, the lows faster. Forming at 31; bar 33 closes 106.67 under the bottom line's 108.57
    const RISING = [[0, 100], [5, 90], [11, 104], [17, 98], [23, 108], [29, 106], [32, 109], [38, 95]]
    const rw = said(path(RISING))
    expect(rw.at(31).forming).toEqual(['rising-wedge'])
    expect(rw.at(32).confirmed).toEqual([])
    expect(rw.at(33).confirmed.map((c) => c.slice(0, 3))).toEqual([['rising-wedge', 'down', 33]])
    const fw = said(path(mirror(RISING)))
    expect(fw.at(31).forming).toEqual(['falling-wedge'])
    expect(fw.at(33).confirmed.map((c) => c.slice(0, 3))).toEqual([['falling-wedge', 'up', 33]])
  })
  it('⛔ CONTROL: a channel of higher highs and higher lows is no pattern at all', () => {
    const s = said(path(CHANNEL))
    for (let i = 0; i <= 46; i++) { expect(s.at(i).forming).toEqual([]); expect(s.at(i).confirmed).toEqual([]) }
  })
  it('⛔ NO REPAINT: what a bar said with only the bars up to it is what it says with all of them', () => {
    for (const way of [DOUBLE_TOP, HEAD_SHOULDERS, SYMMETRICAL, ASCENDING]) {
      const bars = path(way)
      const full = said(bars)
      for (const cut of [20, 27, 31, 33]) {
        if (cut >= bars.length) continue
        const part = said(bars.slice(0, cut + 1))
        expect(part.at(cut)).toEqual(full.at(cut))
      }
    }
  })
  it('a wider tolerance reads looser tops; a tolerance that is no percent is refused', () => {
    // tops 110 and 115: 4.5% apart, a double top at 5% and none at the default 3%
    const LOOSE = [[0, 95], [4, 90], [12, 110], [18, 100], [24, 115], [34, 92]]
    expect(said(path(LOOSE)).at(26).forming).toEqual([])
    expect(said(path(LOOSE), '2, 2, 5').at(26).forming).toEqual(['double-top'])
    expect(() => runScript(Q, SRC('2, 2, 0'), { bars: path(DOUBLE_TOP) })).toThrow()
    expect(() => runScript(Q, SRC('2, 2, 50'), { bars: path(DOUBLE_TOP) })).toThrow()
  })
})
