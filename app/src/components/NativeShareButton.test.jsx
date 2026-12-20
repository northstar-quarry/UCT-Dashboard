import { afterEach, describe, expect, it, vi } from 'vitest'
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import NativeShareButton, { shareUrl } from './NativeShareButton'

// the shape of uct-ios bridge/uctNative.js share (tests/fixtures/ios_bridge.json)
const iosShell = (capabilities = ['share']) => ({
  platform: 'ios', bridgeVersion: 3, capabilities, share: vi.fn(async () => {}),
})

afterEach(() => { cleanup(); delete window.uctNative })

describe('NativeShareButton', () => {
  it('renders nothing in a browser (web pages unchanged)', () => {
    const { container } = render(<NativeShareButton title="x" path="/morning-wire" />)
    expect(container.innerHTML).toBe('')
  })

  it('renders nothing in a shell without the share capability', () => {
    window.uctNative = iosShell([])
    const { container } = render(<NativeShareButton title="x" path="/morning-wire" />)
    expect(container.innerHTML).toBe('')
  })

  it('in the app: opens the native share sheet with this site\'s absolute https link', async () => {
    window.uctNative = iosShell()
    render(<NativeShareButton title="The Morning Wire" text="today" path="/morning-wire" />)
    fireEvent.click(screen.getByRole('button', { name: 'Share: The Morning Wire' }))
    await waitFor(() => expect(window.uctNative.share).toHaveBeenCalledTimes(1))
    expect(window.uctNative.share).toHaveBeenCalledWith({
      title: 'The Morning Wire', text: 'today', url: `${window.location.origin}/morning-wire`,
    })
  })

  it('shareUrl defaults to the current page and never leaves the site', () => {
    expect(shareUrl('/research/NVDA')).toBe(`${window.location.origin}/research/NVDA`)
    expect(shareUrl()).toBe(`${window.location.origin}${window.location.pathname}${window.location.search}`)
    expect(shareUrl('//evil.example/x')).toBe(null)
    expect(shareUrl('https://evil.example/x')).toBe(null)
  })

  it('is placed on the Morning Wire and the ticker (research) page', () => {
    const here = path.dirname(fileURLToPath(import.meta.url))
    const wire = fs.readFileSync(path.join(here, '..', 'pages', 'MorningWire.jsx'), 'utf8')
    const research = fs.readFileSync(path.join(here, '..', 'pages', 'research', 'ResearchHeader.jsx'), 'utf8')
    expect(wire).toMatch(/<NativeShareButton[^>]*path="\/morning-wire"/)
    expect(research).toMatch(/<NativeShareButton[^>]*path=\{`\/research\/\$\{encodeURIComponent\(sym/)
  })
})
