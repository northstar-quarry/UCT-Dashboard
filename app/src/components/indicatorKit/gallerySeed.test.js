// ⭐⭐ (2026-12-10) the gallery entry id rides only on the placed prompt, unedited, on a fresh conversation
import { describe, it, expect, beforeEach } from 'vitest'
import { rememberGallerySeed, galleryIdFor, GALLERY_SEED_TTL_MS } from './gallerySeed'
import { converseBody } from '../chart/builder/authoring/converseClient'

const PROMPT = 'Plot the ADR% (average daily range) over 20 days in its own pane.'
const fresh = { working: null, revision: 0 }

describe('gallerySeed', () => {
  beforeEach(() => sessionStorage.clear())

  it('names the entry for its placed prompt on a fresh conversation', () => {
    rememberGallerySeed('adr-percent', PROMPT, { now: 1000 })
    expect(galleryIdFor(PROMPT, fresh, { now: 2000 })).toBe('adr-percent')
    expect(galleryIdFor(`  ${PROMPT}\n`, fresh, { now: 2000 })).toBe('adr-percent')
  })

  it('CONTROL: never for an edited ask, a working definition, a carried script, a stale seed or none', () => {
    expect(galleryIdFor(PROMPT, fresh)).toBe(null)                                  // nothing placed
    rememberGallerySeed('adr-percent', PROMPT, { now: 1000 })
    expect(galleryIdFor(`${PROMPT} Use 10 days.`, fresh, { now: 2000 })).toBe(null)
    expect(galleryIdFor(PROMPT, { working: { plots: [] } }, { now: 2000 })).toBe(null)
    expect(galleryIdFor(PROMPT, fresh, { now: 2000, script: { lane: 'pine' } })).toBe(null)
    expect(galleryIdFor(PROMPT, fresh, { now: 1000 + GALLERY_SEED_TTL_MS + 1 })).toBe(null)
    expect(rememberGallerySeed('Not An Id', PROMPT)).toBe(false)
  })

  it('converseBody sends gallery_id only when the seed applies', () => {
    const state = { working: null, revision: 0, lineage: null }
    expect(converseBody({ message: PROMPT, state }).gallery_id).toBeUndefined()
    rememberGallerySeed('adr-percent', PROMPT)
    expect(converseBody({ message: PROMPT, state }).gallery_id).toBe('adr-percent')
    expect(converseBody({ message: 'something else', state }).gallery_id).toBeUndefined()
  })
})
