import { describe, it, expect, vi, afterEach } from 'vitest'
import { act, render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react'
import DayAttachments from './DayAttachments'

afterEach(() => { cleanup(); vi.unstubAllGlobals() })

function choose(container) {
  const input = container.querySelector('input[type="file"]')
  const file = new File([new Uint8Array([1, 2, 3])], 'chart.png', { type: 'image/png' })
  fireEvent.change(input, { target: { files: [file] } })
}

describe('DayAttachments: a refused upload', () => {
  it('says why when the server refuses the image for its size (413)', async () => {
    // The door caps the body while it reads it and answers 413.
    // The panel used to say "try again", which cannot work for a file that is too big.
    vi.stubGlobal('fetch', vi.fn(async () => new Response(
      JSON.stringify({ detail: 'Image must be < 5 MB' }), { status: 413 })))
    const onSave = vi.fn()
    const { container } = render(<DayAttachments date="2026-10-07" onSave={onSave} />)
    choose(container)
    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe('That picture is larger than 5 MB. Nothing was added.'))
    expect(screen.queryByText(/try again/)).toBeNull()
    expect(onSave).not.toHaveBeenCalled()
  })

  it('keeps the plain sentence for any other failure', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('<html>Bad Gateway</html>', { status: 502 })))
    const { container } = render(<DayAttachments date="2026-10-07" onSave={vi.fn()} />)
    choose(container)
    await waitFor(() => expect(screen.getByText(/Couldn’t upload this picture\. Nothing was added/)).toBeTruthy())
    expect(container.textContent).not.toContain('<html>')
  })
})

describe('DayAttachments: a link', () => {
  const link = { kind: 'link', url: 'https://tradingview.com/x/1', label: '', addedAt: 'now' }
  const openForm = () => fireEvent.click(screen.getByRole('button', { name: 'Add a link' }))
  const type = (value) => fireEvent.change(screen.getByLabelText('Link URL'), { target: { value } })

  it('the fields are behind "Add a link", and an address typed without https opens as a web page', async () => {
    const onSave = vi.fn(async () => true)
    render(<DayAttachments date="2026-10-07" onSave={onSave} />)
    expect(screen.queryByLabelText('Link URL')).toBeNull()
    openForm()
    type('tradingview.com/x/1')
    fireEvent.click(screen.getByRole('button', { name: 'Add link' }))
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1))
    expect(onSave.mock.calls[0][0].attachments).toEqual([expect.objectContaining({ kind: 'link', url: 'https://tradingview.com/x/1' })])
    await waitFor(() => expect(screen.queryByLabelText('Link URL')).toBeNull())
  })

  it('what is not a web address is refused in words and not saved', () => {
    const onSave = vi.fn()
    render(<DayAttachments date="2026-10-07" onSave={onSave} />)
    openForm()
    for (const bad of ['NVDA entry', 'nvda', 'javascript:alert(1)', 'ftp://a.test/x']) {
      type(bad)
      fireEvent.submit(screen.getByLabelText('Link URL').closest('form'))
      expect(screen.getByRole('alert').textContent, bad).toMatch(/not a web address/)
    }
    expect(onSave).not.toHaveBeenCalled()
  })

  it('a removed one can be put back where it was', async () => {
    const other = { ...link, url: 'https://b.test/', label: 'Weekly' }
    const onSave = vi.fn(async () => true)
    const { rerender } = render(<DayAttachments date="2026-10-07" attachments={[link, other]} onSave={onSave} />)
    fireEvent.click(screen.getByRole('button', { name: 'Remove tradingview.com/x/1' }))
    await waitFor(() => expect(onSave).toHaveBeenLastCalledWith({ attachments: [other] }))
    rerender(<DayAttachments date="2026-10-07" attachments={[other]} onSave={onSave} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Undo' }))
    await waitFor(() => expect(onSave).toHaveBeenLastCalledWith({ attachments: [link, other] }))
    expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull()
  })
})

describe('DayAttachments: while its list is being saved', () => {
  it('its buttons rest, and come back with the answer', async () => {
    let done
    const onSave = vi.fn(() => new Promise((r) => { done = r }))
    const link = { kind: 'link', url: 'https://a.test', label: 'Weekly', addedAt: 'now' }
    render(<DayAttachments date="2026-10-07" attachments={[link]} onSave={onSave} />)
    const remove = screen.getByRole('button', { name: 'Remove Weekly' })
    const picture = screen.getByRole('button', { name: 'Add a picture' })
    expect([remove.disabled, picture.disabled]).toEqual([false, false])
    fireEvent.click(remove)
    expect([remove.disabled, picture.disabled]).toEqual([true, true])
    await act(async () => { done(false) })
    expect([remove.disabled, picture.disabled]).toEqual([false, false])
    expect(screen.getByRole('alert').textContent).toMatch(/Couldn’t remove it/)
  })
})

describe('DayAttachments: an image that uploaded', () => {
  const image = { kind: 'image', url: '/x.png', label: 'chart.png', addedAt: 'now' }
  it('says so when the day did not save, instead of nothing', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(image), { status: 200 })))
    const { container } = render(<DayAttachments date="2026-10-07" onSave={vi.fn(async () => false)} />)
    choose(container)
    await waitFor(() => expect(screen.getByText(/Couldn’t upload this picture\. Nothing was added/)).toBeTruthy())
  })

  it('keeps a link added while it was uploading, and saves the attachments alone', async () => {
    let done
    vi.stubGlobal('fetch', vi.fn(() => new Promise((r) => { done = () => r(new Response(JSON.stringify(image), { status: 200 })) })))
    const onSave = vi.fn(async () => true)
    const link = { kind: 'link', url: 'https://a.test', label: '', addedAt: 'now' }
    const { container, rerender } = render(<DayAttachments date="2026-10-07" attachments={[]} onSave={onSave} />)
    choose(container)
    rerender(<DayAttachments date="2026-10-07" attachments={[link]} onSave={onSave} />)
    done()
    await waitFor(() => expect(onSave).toHaveBeenCalledWith({ attachments: [link, image] }))
    expect(screen.queryByText(/Nothing was added/)).toBeNull()
  })
})
