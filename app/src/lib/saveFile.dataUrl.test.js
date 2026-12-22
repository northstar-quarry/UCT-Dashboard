import { describe, it, expect } from 'vitest'
import { dataUrlToBlob } from './saveFile'

describe('dataUrlToBlob', () => {
  it('decodes a base64 PNG data URL to the same bytes and type', async () => {
    const blob = dataUrlToBlob('data:image/png;base64,iVBORw0KGgo=')
    expect(blob.type).toBe('image/png')
    const bytes = new Uint8Array(await blob.arrayBuffer())
    expect(Array.from(bytes)).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  })
  it('decodes a percent-encoded text data URL', async () => {
    const blob = dataUrlToBlob('data:text/csv,a%2Cb%0A1%2C2')
    expect(blob.type).toBe('text/csv')
    expect(await blob.text()).toBe('a,b\n1,2')
  })
  it('refuses something that is not a data URL', () => {
    expect(() => dataUrlToBlob('blob:x')).toThrow()
  })
})
