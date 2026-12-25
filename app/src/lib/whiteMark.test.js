import { describe, it, expect } from 'vitest'
import { isWhiteMark, imageIsWhiteMark } from './whiteMark'

const px = (list) => Uint8ClampedArray.from(list.flat())
const many = (n, p) => Array.from({ length: n }, () => p)
const CLEAR = [0, 0, 0, 0], WHITE = [250, 250, 250, 255], BLUE = [42, 90, 218, 255]

describe('a white mark on nothing (XRP, Cardano)', () => {
  it('white on a see-through ground is one', () => {
    expect(isWhiteMark(px([...many(75, CLEAR), ...many(25, WHITE)]))).toBe(true)
  })
  it('CONTROL: a coloured mark, a coloured mark with white in it, a white picture edge to edge and an empty one are not', () => {
    expect(isWhiteMark(px([...many(75, CLEAR), ...many(25, BLUE)]))).toBe(false)
    expect(isWhiteMark(px([...many(50, CLEAR), ...many(30, BLUE), ...many(20, WHITE)]))).toBe(false)
    expect(isWhiteMark(px(many(100, WHITE)))).toBe(false)
    expect(isWhiteMark(px(many(100, CLEAR)))).toBe(false)
  })
  it('an image that cannot be read is drawn as ever', () => {
    expect(imageIsWhiteMark(null)).toBe(false)
  })
})
