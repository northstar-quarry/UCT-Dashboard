// What a page about one trade or one stock is made of (pageParts.jsx).
import { useEffect } from 'react'
import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { Field, Figure, Fold, NoFigure, Signed } from './pageParts'

describe('a folded card', () => {
  it('builds what it holds when it is first opened, and keeps it when it is closed again', () => {
    const built = vi.fn()
    function Chart() { useEffect(() => { built() }, []); return <p>the chart</p> }
    render(<Fold title="Similar trades" note="3 of them"><Chart /></Fold>)
    const head = screen.getByRole('button', { name: 'Similar trades 3 of them' })
    expect(head).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByText('the chart')).toBeNull()
    fireEvent.click(head)
    expect(head).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByText('the chart')).toBeVisible()
    fireEvent.click(head)
    expect(screen.getByText('the chart')).not.toBeVisible()
    fireEvent.click(head)
    expect(screen.getByText('the chart')).toBeVisible()
    expect(built).toHaveBeenCalledTimes(1)
  })
})

describe('figures and fields', () => {
  it('a figure that is not there is a dash that says why, to a mouse and to a screen reader', () => {
    render(<Figure name="R-multiple"><NoFigure why="No stop was logged." /></Figure>)
    const dash = screen.getByTitle('No stop was logged.')
    expect(dash).toHaveTextContent('— No stop was logged.')
    expect(dash.querySelector('.sr-only')).toHaveTextContent('No stop was logged.')
  })

  it('a result is up, down or neither', () => {
    render(<><Signed n={5}>up</Signed><Signed n={-5}>down</Signed><Signed n={0}>flat</Signed></>)
    const [up, down, flat] = ['up', 'down', 'flat'].map((w) => screen.getByText(w).className)
    expect(up).not.toBe('')
    expect(down).not.toBe('')
    expect(up).not.toBe(down)
    expect(flat).toBe('')
  })

  it('a field names its control when there is one', () => {
    render(<><Field label="Notes" htmlFor="n"><textarea id="n" /></Field><Field label="Setup"><p>VCP</p></Field></>)
    expect(screen.getByLabelText('Notes')).toBeInTheDocument()
    expect(screen.getByText('Setup').tagName).toBe('SPAN')
  })
})
