import { describe, it, expect, beforeEach } from 'vitest'
import { latchRuntimePanePermission, tvStartPermitted, __resetRuntimePanePermission } from './runtimePanePermission'

describe('PINE_TV_START, as the page hears it', () => {
  beforeEach(() => __resetRuntimePanePermission())
  it('nothing heard, or a server that does not send it, is off', () => {
    expect(tvStartPermitted()).toBe(false)
    latchRuntimePanePermission({ pine_runtime_pane_enabled: true })
    latchRuntimePanePermission(null)
    expect(tvStartPermitted()).toBe(false)
  })
  it('the first answer decides the tab; a later no is applied, a later yes waits for a reload', () => {
    latchRuntimePanePermission({ pine_runtime_pane_enabled: true, pine_tv_start_enabled: true })
    expect(tvStartPermitted()).toBe(true)
    latchRuntimePanePermission({ pine_runtime_pane_enabled: true, pine_tv_start_enabled: false })
    expect(tvStartPermitted()).toBe(false)
    latchRuntimePanePermission({ pine_runtime_pane_enabled: true, pine_tv_start_enabled: true })
    expect(tvStartPermitted()).toBe(false)
  })
})
