// ⚡ (2026-12-03, the owner's board: search keystrokes 32% <= 40 ms, 2.1 s of `set src` over 152 keystrokes) THE RESULT ROWS
// ARE KEYED BY THE ROW, NOT ITS POSITION (SymbolSearch resultKeys): a keystroke that moves a row keeps its key, so React keeps
// its element and its logo's image instead of remounting it.
//   K1 a ticker keeps its key when a keystroke moves it to another position
//   K2 a typed "Go to" row and a real row of one ticker get different keys; a repeated row is numbered (keys stay unique)
// Mutation proof: the key made positional again (`${ticker}-${i}`) -> K1 red.
import { describe, it, expect } from 'vitest'
import { resultKeys } from './SymbolSearch'

const keys = (rows) => resultKeys(rows).map(([, k]) => k)

describe('SymbolSearch result keys', () => {
  it('K1 a ticker keeps its key when a keystroke moves it', () => {
    const a = keys([{ ticker: 'NVDA' }, { ticker: 'NVO' }, { ticker: 'NVR' }])
    const b = keys([{ ticker: 'NVO' }, { ticker: 'NVDA' }])
    expect(b[1]).toBe(a[0])
    expect(b[0]).toBe(a[1])
  })
  it('K2 a typed row and a real row of one ticker differ; a repeated row is numbered', () => {
    const k = keys([{ ticker: 'XYZ', _typed: true }, { ticker: 'XYZ' }, { ticker: 'XYZ' }, { ticker: 'GDP', economic: true }])
    expect(new Set(k).size).toBe(4)
    expect(k[0]).not.toBe(k[1])
  })
})
