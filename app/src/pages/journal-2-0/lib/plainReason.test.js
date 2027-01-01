// What a member is told when a write was refused: the server's own sentence, or the caller's; never a code, a stack or a list of
// field errors.
import { describe, it, expect } from 'vitest'
import plainReason from './plainReason'

const MINE = "Couldn't save that. Try again."

describe('plainReason', () => {
  it('keeps a sentence the server wrote', () => {
    for (const said of ['A property with this name exists already.', 'That is not a ticker symbol.', 'A note holds at most 200 widgets.', 'Pick a day in (2026) first.']) {
      expect(plainReason(new Error(said), MINE)).toBe(said)
      expect(plainReason(said, MINE)).toBe(said)
    }
  })

  it.each([
    ['a status code', new Error('HTTP 500')],
    ['a status with its words', new Error('500 Internal Server Error')],
    ['a status behind some words', new Error('Request failed (500)')],
    ['a status in the middle of them', new Error('Request failed with status code 502 for now')],
    ['an object that lost its words', new Error('[object Object]')],
    ['a list of field errors', new Error('[{"loc":["body","title"],"msg":"field required"}]')],
    ['a page of the proxy', new Error('<html><body>Bad gateway at the edge</body></html>')],
    ['words that say nothing', new Error('Something went wrong')],
    ['the same with a code', new Error('Something went wrong (500)')],
    ['a request that got no answer', new TypeError('Failed to fetch the thing you asked for')],
    ['a wall of text', new Error(`Traceback of a call ${'x'.repeat(300)}`)],
    ['no message', new Error('')],
    ['nothing at all', undefined],
  ])('%s gives way to the caller\'s own sentence', (_, error) => {
    expect(plainReason(error, MINE)).toBe(MINE)
  })
})
