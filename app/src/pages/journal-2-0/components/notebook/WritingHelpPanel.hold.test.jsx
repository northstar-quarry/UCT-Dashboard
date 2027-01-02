import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { reloadHolds } from '../../../../lib/reloadHolds'
import WritingHelp from './WritingHelpPanel'

// A draft is stored nowhere until it is accepted: the page does not reload itself over it (lib/quietReload.js, review of #7040).
let answer
vi.mock('../../lib/writingHelpStream', async (real) => ({
  ...(await real()), streamWritingHelp: () => new Promise((resolve) => { answer = resolve }),
}))

describe('a draft of the writing help holds the page', () => {
  it.each(['Accept', 'Discard'])('while it is written and while it waits, until %s', async (button) => {
    const slot = document.body.appendChild(document.createElement('div'))
    const capture = () => ({ scope: 'note', text: 'words', range: null, originalText: null })
    render(<WritingHelp slot={slot} editor={null} noteId="n1" capture={capture} onAccept={() => ({ ok: true })} onDone={() => {}} />)
    expect(reloadHolds()).toEqual([])
    fireEvent.click(screen.getByText('Write it'))
    await waitFor(() => expect(reloadHolds()).toEqual(['a draft in the notebook']))
    answer({ ok: true, text: 'Better words.', model: 'm', action: 'rewrite', instruction: 'i' })
    await screen.findByText(button)
    expect(reloadHolds()).toEqual(['a draft in the notebook'])
    fireEvent.click(screen.getByText(button))
    await waitFor(() => expect(reloadHolds()).toEqual([]))
    slot.remove()
  })
})
