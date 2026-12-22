// iOS PR-6: the live chat stream is one broadcast to every subscriber, so a member's blocks are
// applied in the client. A blocked member's live messages and typing never reach the screen;
// messages already on screen leave when the block is set; another member's still arrive.
import { describe, it, expect, vi, afterEach } from 'vitest'
import { onEvent, setBlockedMembers, getChannelSnapshot, refreshBlocks } from './chatStreamManager'

const msg = (id, author) => ({ channel: 'blk-room', data: { id, author_id: author, body: '' } })
const ids = () => getChannelSnapshot('blk-room').messages.map((m) => m.id)

afterEach(() => { setBlockedMembers([]); vi.restoreAllMocks() })

describe('chat stream block filter', () => {
  it('drops a blocked author live, keeps everyone else, and clears what is on screen', () => {
    onEvent('message', msg(1, 'u-b'))
    onEvent('message', msg(2, 'u-c'))
    expect(ids()).toEqual([1, 2])
    setBlockedMembers(['u-b'])
    expect(ids()).toEqual([2])
    onEvent('message', msg(3, 'u-b'))
    onEvent('message_edited', msg(1, 'u-b'))
    onEvent('message', msg(4, 'u-c'))
    expect(ids()).toEqual([2, 4])
    onEvent('typing', { channel: 'blk-room', data: { user_id: 'u-b', name: 'B' } })
    expect(getChannelSnapshot('blk-room').typing.map((t) => t.user_id)).toEqual([])
    onEvent('typing', { channel: 'blk-room', data: { user_id: 'u-c', name: 'C' } })
    expect(getChannelSnapshot('blk-room').typing.map((t) => t.user_id)).toEqual(['u-c'])
  })

  it('reads the block set from the server, and an off switch (404) is an empty set', async () => {
    globalThis.fetch = vi.fn(async () => ({ ok: true, json: async () => ({ blocks: [{ member_id: 'u-z' }] }) }))
    await refreshBlocks()
    onEvent('message', msg(10, 'u-z'))
    expect(ids()).not.toContain(10)
    globalThis.fetch = vi.fn(async () => ({ ok: false, status: 404, json: async () => ({}) }))
    await refreshBlocks()
    onEvent('message', msg(11, 'u-z'))
    expect(ids()).toContain(11)
  })
})
