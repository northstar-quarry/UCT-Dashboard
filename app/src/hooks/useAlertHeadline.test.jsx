import { describe, it, expect } from 'vitest'
import { DEFINITIONS_CACHE_KEY } from './useAlertHeadline'
import { USER_DEFINITIONS_KEY } from './useUserDefinitions'

describe('useAlertHeadline reads the chart\'s own definitions cache', () => {
  it('its key is useUserDefinitions\' key (a second spelling would read an empty cache forever)', () => {
    expect(DEFINITIONS_CACHE_KEY).toBe(USER_DEFINITIONS_KEY)
  })
})
