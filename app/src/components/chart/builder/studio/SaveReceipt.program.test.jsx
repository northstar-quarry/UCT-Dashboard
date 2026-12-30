// (2026-12-29) The save receipt offers "How has it done?" for a JavaScript indicator that is a screen (one output):
// it has no result identity of its own, so it is asked as a program (`EvidenceTab`'s `program`).
import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import SaveReceipt, { EVIDENCE_LABEL } from './SaveReceipt'

vi.mock('../../../../hooks/useIndicatorTables', () => ({ useIndicatorTableCatalog: () => [] }))
vi.mock('../EvidenceTab', () => ({
  default: (props) => (
    <div data-testid="evidence-stub" data-def={props.defId} data-hash={String(props.defHash)}
      data-program={'program' in props ? String(props.program) : 'absent'} />
  ),
}))

const ID = 'u_0123456789ab'
const receipt = (insight) => ({ status: 'complete', title: 'Indicator saved and added',
  items: [{ kind: 'definition', ok: true, text: 'Saved.' }], insight })
const show = (insight) => render(<MemoryRouter><SaveReceipt receipt={receipt(insight)} onDismiss={() => {}} /></MemoryRouter>)

describe('SaveReceipt: a program that is a screen', () => {
  it('⭐ offers the study and asks it as a program', async () => {
    show({ defId: ID, defHash: null, column: null, program: true })
    fireEvent.click(screen.getByRole('button', { name: EVIDENCE_LABEL }))
    const stub = await screen.findByTestId('evidence-stub')
    expect(stub.getAttribute('data-def')).toBe(ID)
    expect(stub.getAttribute('data-hash')).toBe('null')
    expect(stub.getAttribute('data-program')).toBe('true')
  })

  it('CONTROL: a program that is not a screen is offered none; a formula is asked as before', async () => {
    const { unmount } = show({ defId: ID, defHash: null, column: null })
    expect(screen.queryByRole('button', { name: EVIDENCE_LABEL })).toBeNull()
    unmount()
    show({ defId: ID, defHash: 'h1', column: null })
    fireEvent.click(screen.getByRole('button', { name: EVIDENCE_LABEL }))
    const stub = await screen.findByTestId('evidence-stub')
    expect(stub.getAttribute('data-hash')).toBe('h1')
    expect(stub.getAttribute('data-program')).toBe('absent')
  })
})
