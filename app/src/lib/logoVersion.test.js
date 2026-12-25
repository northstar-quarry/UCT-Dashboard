import { afterEach, describe, expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import { createElement } from 'react'
import { COIN_LOGO_VERSION, LOGO_ASSET_VERSION } from './logoVersion'
import CompanyLogo, { logoVersion } from '../components/CompanyLogo'
import { prefetchLogos } from '../utils/prefetchLogos'

describe('logo addresses', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('a coin has a version of its own, so a wrong picture cached for a year is asked again and no stock logo is', () => {
    expect(logoVersion('SUIUSD')).toBe(COIN_LOGO_VERSION)
    expect(logoVersion('NVDA')).toBe(LOGO_ASSET_VERSION)
    expect(logoVersion('USD')).toBe(LOGO_ASSET_VERSION)      // (a fund's ticker)
    expect(COIN_LOGO_VERSION).not.toBe(LOGO_ASSET_VERSION)
  })

  it('the prefetch warms the very address the logo then asks for', () => {
    const asked = []
    vi.stubGlobal('Image', class { set src(v) { asked.push(v) } })
    prefetchLogos(['SUIUSD', 'NVDA'])
    vi.unstubAllGlobals()
    render(createElement('div', null, createElement(CompanyLogo, { sym: 'SUIUSD' }), createElement(CompanyLogo, { sym: 'NVDA' })))
    expect(asked).toEqual([screen.getByAltText('SUIUSD logo').getAttribute('src'), screen.getByAltText('NVDA logo').getAttribute('src')])
  })
})
