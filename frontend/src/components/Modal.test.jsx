import { describe, it, expect, vi } from 'vitest'
import { render, fireEvent } from '@testing-library/react'
import Modal from './Modal'

describe('Modal', () => {
  it('closes on Escape', () => {
    const onClose = vi.fn()
    render(<Modal isOpen onClose={onClose} title="Only">body</Modal>)
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('closes only the top dialog when one is stacked on another', () => {
    const closeOuter = vi.fn()
    const closeInner = vi.fn()
    render(
      <Modal isOpen onClose={closeOuter} title="Outer">
        <Modal isOpen onClose={closeInner} title="Inner">inner</Modal>
      </Modal>
    )
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(closeInner).toHaveBeenCalledTimes(1)
    expect(closeOuter).not.toHaveBeenCalled()
  })
})
