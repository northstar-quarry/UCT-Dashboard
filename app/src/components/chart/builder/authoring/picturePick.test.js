// G1 — the picture a conversation turn carries, and only that.
import { describe, it, expect } from 'vitest'
import { pictureFromDataUrl, pictureBody, readPicture, PICTURE_ACCEPT } from './picturePick'
import { converseBody } from './converseClient'
import { newAuthoringState } from './index'

describe('picturePick', () => {
  it('reads a data URL as the turn picture', () => {
    expect(pictureFromDataUrl('data:image/png;base64,iVBORw0KGgo=', 'shot.png'))
      .toEqual({ name: 'shot.png', media_type: 'image/png', data: 'iVBORw0KGgo=' })
    expect(pictureFromDataUrl('not a data url')).toBeNull()
    expect(pictureFromDataUrl('data:image/png,plain')).toBeNull()
  })

  it('the request carries the type and the data, nothing else', () => {
    expect(pictureBody({ name: 'n', media_type: 'image/png', data: 'AAAA', extra: 1 })).toEqual({ media_type: 'image/png', data: 'AAAA' })
    expect(pictureBody({ media_type: 'image/png', data: '' })).toBeNull()
    expect(pictureBody({ data: 'AAAA' })).toBeNull()
    expect(pictureBody(null)).toBeNull()
  })

  it('the wire sends what it is handed: the server decides (a file is explained before it is attached, `pictureProblem`)', () => {
    expect(pictureBody({ media_type: 'image/tiff', data: 'AAAA' })).toEqual({ media_type: 'image/tiff', data: 'AAAA' })
    expect(PICTURE_ACCEPT).toBe('image/png,image/jpeg,image/gif,image/webp')
  })

  it('a file that cannot be read resolves null, never throws', async () => {
    expect(await readPicture(null)).toBeNull()
    class Broken { readAsDataURL() { throw new Error('no') } }
    expect(await readPicture({ name: 'x.png' }, Broken)).toBeNull()
  })

  it('the wire: a turn with a picture sends `image`, a turn without sends none', () => {
    const state = newAuthoringState()
    const withIt = converseBody({ message: 'build this', state, image: { name: 'n', media_type: 'image/png', data: 'AAAA' } })
    expect(withIt.image).toEqual({ media_type: 'image/png', data: 'AAAA' })
    expect('image' in converseBody({ message: 'build this', state })).toBe(false)
    expect('image' in converseBody({ message: 'build this', state, image: { media_type: 'image/png' } })).toBe(false)
  })
})
