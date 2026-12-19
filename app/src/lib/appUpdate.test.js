import { describe, expect, it } from 'vitest'
import { appUpdateState, compareVersions, parseVersion } from './appUpdate'

const cfg = { min_version: { ios: '1.2.0', android: null }, store_url: { ios: 'https://apps.apple.com/x', android: 'https://play.google.com/y' } }

describe('appUpdate', () => {
  it('parses versions and ignores a pre-release suffix', () => {
    expect(parseVersion('1.2.3')).toEqual([1, 2, 3])
    expect(parseVersion('1.2.3-beta.1')).toEqual([1, 2, 3])
    expect(parseVersion('1.2')).toBeNull()
    expect(parseVersion(undefined)).toBeNull()
  })

  it('compares numerically, not as text', () => {
    expect(compareVersions('1.10.0', '1.9.0')).toBe(1)
    expect(compareVersions('1.2.0', '1.2.0')).toBe(0)
    expect(compareVersions('0.9.9', '1.0.0')).toBe(-1)
    expect(compareVersions('x', '1.0.0')).toBeNull()
  })

  it('requires an update only below a set minimum', () => {
    expect(appUpdateState({ platform: 'ios', appVersion: '1.1.9' }, cfg)).toEqual(
      { required: true, platform: 'ios', minVersion: '1.2.0', storeUrl: 'https://apps.apple.com/x' })
    expect(appUpdateState({ platform: 'ios', appVersion: '1.2.0' }, cfg).required).toBe(false)
    expect(appUpdateState({ platform: 'android', appVersion: '0.0.1' }, cfg).required).toBe(false) // no minimum
  })

  it('never blocks what it cannot read, nor a browser or the desktop app', () => {
    expect(appUpdateState({ platform: 'ios' }, cfg).required).toBe(false)              // no version
    expect(appUpdateState({ platform: 'ios', appVersion: '1.0.0' }, null).required).toBe(false)
    expect(appUpdateState({ platform: 'desktop', appVersion: '0.0.1' }, cfg)).toEqual({ required: false })
    expect(appUpdateState(null, cfg)).toEqual({ required: false })
  })
})
