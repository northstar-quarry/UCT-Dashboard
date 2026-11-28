// Gap audit C7: more than four panels on a board, named arrangements, resizable splits.
// The model half: boardModel (counts, the stored shape older code reads, geometry kept) and
// boardLayout (the arrangement table, tracks, dividers, the edge maths).
import { describe, it, expect } from 'vitest'
import {
  AUTO_VISIBLE, LEGACY_VISIBLE, MAX_PANELS, MAX_VISIBLE, PANEL_COUNTS, TRACK_MAX, TRACK_MIN, boardSnapshot,
  closePanel, decodeShare, defaultLayout, duplicatePanel, emptyLibrary, encodeShare, normalizeLayout, openBoard,
  growCap, panelBeside, readLayout, readLibrary, saveBoard, serializeLayout, setCount, shownCount, storedShape, undoClose,
} from './boardModel'
import {
  ARRANGEMENTS, arrangementOf, arrangementsFor, colsOf, dividersOf, edgeRange, evenTracks, gridVars, placeEdge,
  roundTracks, rowsOf, setArrangement, setTrackSizes, trackSizes,
} from './boardLayout'
import { boardSignature } from './boardTabs'

/** The count check every build before C7 ran on a stored board (boardModel.normalizeLayout,
 *  origin/master 714a5a0d53), quoted so the "older code" half of the round trip is real. */
const legacyCount = (v) => (Number.isInteger(v.count) && v.count >= 1 && v.count <= 4 ? v.count : 1)

const board = (n) => setCount(defaultLayout(), n)

describe('counts', () => {
  it('the member picks 1, 2, 3, 4, 6 or 8; 8 is every kept panel', () => {
    expect(PANEL_COUNTS).toEqual([1, 2, 3, 4, 6, 8])
    expect(MAX_VISIBLE).toBe(MAX_PANELS)
    expect(AUTO_VISIBLE).toBe(4)
  })

  it('a count past the four kept panels adds the missing slots, each a real panel, ids unique', () => {
    const six = board(6)
    expect(six.count).toBe(6)
    expect(six.panels).toHaveLength(6)
    expect(six.panels.slice(4).map((p) => p.code)).toEqual(['FA', 'MOST'])
    expect(new Set(six.panels.map((p) => p.id)).size).toBe(6)
    const eight = setCount(six, 8)
    expect(eight.panels).toHaveLength(8)
    expect(eight.panels.slice(0, 6).map((p) => p.id)).toEqual(six.panels.map((p) => p.id))   // nothing replaced
  })

  it('5 and 7 are never picked, but closing one of six or eight leaves them', () => {
    expect(setCount(defaultLayout(), 5).count).toBe(1)
    const five = closePanel(board(6), 2).layout
    expect(five.count).toBe(5)
    expect(normalizeLayout(five).count).toBe(5)
    expect(arrangementOf(five).id).toBe('5a')
    expect(closePanel(board(8), 0).layout.count).toBe(7)
  })

  it('one-panel steps stay within four on a board of four, grow to eight past it; a link from a list stops at four', () => {
    const four = board(4)
    expect(growCap(four)).toBe(4)
    expect(duplicatePanel(four, 0)).toMatchObject({ ok: false, reason: 'full' })   // 2 by 2 never jumps to 5
    expect(duplicatePanel(board(6), 0)).toMatchObject({ ok: true, layout: { count: 7 } })
    expect(duplicatePanel(board(8), 0)).toMatchObject({ ok: false, reason: 'full' })
    const closed = closePanel(board(6), 1).layout
    expect(undoClose(closed).layout.count).toBe(6)
    const reopenedOnFour = undoClose(setCount(closePanel(four, 1).layout, 4)).layout
    expect(reopenedOnFour.count).toBe(4)                                            // parks, as before
    expect(panelBeside(four, 0, 'MOVE')).toMatchObject({ added: false })
    expect(panelBeside(board(3), 0, 'MOVE')).toMatchObject({ added: true })
    expect(panelBeside(board(6), 0, 'MOVE')).toMatchObject({ added: false, index: 1 })
  })
})

describe('the stored shape: older code opens the first four, this code opens them all', () => {
  it('a board showing six is stored as count 4 + shown 6', () => {
    const stored = JSON.parse(serializeLayout(board(6)))
    expect(stored).toMatchObject({ count: LEGACY_VISIBLE, shown: 6 })
    expect(legacyCount(stored)).toBe(4)                      // older code: four panels, not one
    expect(readLayout(JSON.stringify(stored))).toMatchObject({ status: 'ok', layout: { count: 6 } })
  })

  it('a board of four or fewer stores exactly what it stored before: no shown, no arr, no sizes', () => {
    for (const n of [1, 2, 3, 4]) {
      const l = board(n)
      const text = serializeLayout(l)
      expect(text).toBe(JSON.stringify(normalizeLayout(l)))
      const v = JSON.parse(text)
      expect(Object.keys(v)).toEqual(['v', 'count', 'focus', 'density', 'activeChannel', 'channels', 'panels', 'closed'])
      expect(legacyCount(v)).toBe(n)
    }
  })

  it('a stored blob from before C7 reads as it did', () => {
    const raw = JSON.stringify({ ...defaultLayout(), count: 4 })
    expect(readLayout(raw).layout.count).toBe(4)
    expect(arrangementOf(readLayout(raw).layout).id).toBe('4a')
  })

  it('shown outside 5..8 is ignored, and count wins as before', () => {
    expect(normalizeLayout({ ...defaultLayout(), count: 2, shown: 9 }).count).toBe(2)
    expect(normalizeLayout({ ...defaultLayout(), count: 2, shown: 3 }).count).toBe(2)
    expect(normalizeLayout({ ...defaultLayout(), count: 9 }).count).toBe(1)
  })

  it('a saved board, a tab copy and a share link round-trip six panels, and say four to older code', () => {
    const six = setTrackSizes(setArrangement(board(6), '6b'), '6b', 'r', [50, 25, 25])
    const snap = boardSnapshot(six, {})
    expect(snap).toMatchObject({ count: 4, shown: 6 })
    expect(shownCount(snap)).toBe(6)
    const lib = saveBoard(emptyLibrary(), 'Six', six, {}, 1).library
    const back = readLibrary(JSON.stringify(lib)).library.boards[0].layout
    expect(legacyCount(lib.boards[0].layout)).toBe(4)
    const opened = openBoard(back).layout
    expect(opened.count).toBe(6)
    expect(arrangementOf(opened).id).toBe('6b')
    expect(trackSizes(opened).r).toEqual([50, 25, 25])
    const shared = decodeShare(encodeShare('Six', six, {}))
    expect(openBoard(shared.layout).layout.count).toBe(6)
    expect(shared.layout.sizes).toEqual({ '6b': { r: [50, 25, 25] } })
  })

  it('the tab signature counts six panels as six (geometry is not part of it)', () => {
    const six = board(6)
    expect(boardSignature(boardSnapshot(six))).not.toBe(boardSignature(boardSnapshot(board(4))))
    const moved = setTrackSizes(six, '6a', 'c', [50, 25, 25])
    expect(boardSignature(boardSnapshot(moved))).toBe(boardSignature(boardSnapshot(six)))
  })
})

describe('arrangements', () => {
  it('every count has one; the first of each is today\'s grid', () => {
    for (let n = 1; n <= MAX_VISIBLE; n += 1) expect(arrangementsFor(n).length).toBeGreaterThan(0)
    expect(arrangementsFor(2)[0].rows).toEqual(['ab'])
    expect(arrangementsFor(3)[0].rows).toEqual(['abc'])
    expect(arrangementsFor(4)[0].rows).toEqual(['ab', 'cd'])
  })

  it('each template names exactly its count of panels, a..n in order, each a rectangle', () => {
    for (const [n, list] of Object.entries(ARRANGEMENTS)) {
      for (const a of list) {
        expect(a.id[0]).toBe(n)
        expect(a.rows.every((r) => r.length === colsOf(a))).toBe(true)
        const letters = [...new Set(a.rows.join(''))].sort()
        expect(letters.join('')).toBe('abcdefgh'.slice(0, Number(n)))
        for (const ch of letters) {
          const cells = a.rows.flatMap((r, i) => r.split('').map((c, j) => (c === ch ? [i, j] : null))).filter(Boolean)
          const rs = cells.map((c) => c[0]); const cs = cells.map((c) => c[1])
          const area = (Math.max(...rs) - Math.min(...rs) + 1) * (Math.max(...cs) - Math.min(...cs) + 1)
          expect(area).toBe(cells.length)
        }
      }
    }
  })

  it('picking one saves it for that count only; the default removes the key', () => {
    const l = setArrangement(board(4), '4b')
    expect(l.arr).toEqual({ 4: '4b' })
    expect(arrangementOf(l).id).toBe('4b')
    expect(arrangementOf(setCount(l, 2)).id).toBe('2a')          // another count: its own default
    expect(arrangementOf(setCount(setCount(l, 2), 4)).id).toBe('4b')   // back: remembered
    expect(setArrangement(l, '4a').arr).toBeUndefined()
    expect(setArrangement(l, '6a')).toBe(l)                        // not this count's
    expect(setArrangement(l, 'zz')).toBe(l)
  })

  it('a stored id the table does not know, or for another count, falls back to the default', () => {
    expect(arrangementOf(normalizeLayout({ ...board(4), arr: { 4: '4z' } })).id).toBe('4a')
    expect(normalizeLayout({ ...board(4), arr: { 4: '6a' } }).arr).toBeUndefined()
  })
})

describe('tracks and splits', () => {
  it('even tracks are whole percents adding to 100', () => {
    expect(evenTracks(2)).toEqual([50, 50])
    expect(evenTracks(3)).toEqual([33, 33, 34])
    expect(evenTracks(4)).toEqual([25, 25, 25, 25])
  })

  it('an unresized board draws 1fr tracks (exactly today), a resized one its percents', () => {
    const a = arrangementOf(board(4))
    expect(gridVars(a, trackSizes(board(4)))).toMatchObject({ '--bl-cols': '1fr 1fr', '--bl-rows': '1fr 1fr', '--bl-areas': '"a b" "c d"' })
    const l = setTrackSizes(board(4), '4a', 'c', [60, 40])
    expect(gridVars(a, trackSizes(l))).toMatchObject({ '--bl-cols': '60fr 40fr', '--bl-x1': '60%', '--bl-x2': '100%' })
  })

  it('sizes are bounded, rounded, and even ones are not stored', () => {
    const l = board(2)
    expect(setTrackSizes(l, '2a', 'c', [62.4, 37.6]).sizes).toEqual({ '2a': { c: [62, 38] } })
    expect(setTrackSizes(l, '2a', 'c', [50, 50]).sizes).toBeUndefined()
    expect(setTrackSizes(l, '2a', 'c', [40, 30, 30])).toEqual(l)           // wrong length: dropped
    expect(normalizeLayout({ ...l, sizes: { '2a': { c: [10, 90] } } }).sizes).toBeUndefined()
    expect(normalizeLayout({ ...l, sizes: { '2a': { c: [60, 50] } } }).sizes).toBeUndefined()
    expect(normalizeLayout({ ...l, sizes: { '2a': { c: [60.5, 39.5] } } }).sizes).toBeUndefined()
    expect(normalizeLayout({ ...l, sizes: { '2a': { c: [60, 40] }, bad: { c: [60, 40] } } }).sizes).toEqual({ '2a': { c: [60, 40] } })
  })

  it('a drag trades size between two tracks only, and never past the bounds', () => {
    expect(placeEdge([25, 25, 25, 25], 2, 60)).toEqual([25, 35, 15, 25])
    expect(placeEdge([25, 25, 25, 25], 2, 49)).toEqual([25, 24, 26, 25])
    expect(placeEdge([50, 50], 1, 99)).toEqual([TRACK_MAX, 15])
    expect(placeEdge([50, 50], 1, 1)).toEqual([TRACK_MIN, 85])
    expect(edgeRange([50, 50], 1)).toEqual({ min: 15, max: 85 })
    expect(edgeRange([25, 25, 25, 25], 2)).toEqual({ min: 40, max: 60 })
    expect(roundTracks([33.4, 33.3, 33.3]).reduce((s, x) => s + x, 0)).toBe(100)
  })

  it('dividers sit where two panels meet: 1 + 3 has one full-height line and two right-hand rows', () => {
    const a = arrangementsFor(4).find((x) => x.id === '4b')
    expect(dividersOf(a)).toEqual([
      { axis: 'col', k: 1, from: 0, to: 3 },
      { axis: 'row', k: 1, from: 1, to: 2 },
      { axis: 'row', k: 2, from: 1, to: 2 },
    ])
    expect(dividersOf(arrangementsFor(4)[0])).toHaveLength(2)
    expect(dividersOf(arrangementsFor(1)[0])).toEqual([])
    expect(dividersOf(arrangementsFor(8)[0])).toHaveLength(4)
    const wide = arrangementsFor(3).find((x) => x.id === '3c')
    expect(dividersOf(wide)).toEqual([{ axis: 'col', k: 1, from: 1, to: 2 }, { axis: 'row', k: 1, from: 0, to: 2 }])
    expect(rowsOf(wide)).toBe(2)
  })

  it('sizes are kept per arrangement, so switching back keeps them', () => {
    let l = setTrackSizes(board(4), '4a', 'c', [70, 30])
    l = setArrangement(l, '4b')
    expect(trackSizes(l).c).toEqual([50, 50])
    l = setArrangement(l, '4a')
    expect(trackSizes(l).c).toEqual([70, 30])
    expect(storedShape(l)).toBe(l)
  })
})
