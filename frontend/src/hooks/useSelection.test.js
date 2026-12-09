import { describe, it, expect, beforeEach } from 'vitest'
import { act, renderHook } from '@testing-library/react'
import { clearStoredSelection, useSelection } from './useSelection'

const q = (id, marks = 2) => ({ id, marks, paper_info: { school_name: 'RI', year: 2024 }, question_number: id })
const locked = { ...q(9), locked: true }

beforeEach(() => sessionStorage.clear())

describe('useSelection', () => {
  it('toggles, merges without duplicates, removes and clears', () => {
    const { result } = renderHook(() => useSelection(1))
    act(() => result.current.toggle(q(1)))
    act(() => result.current.merge([q(1), q(2)]))
    expect(result.current.items.map(it => it.id)).toEqual([1, 2])
    expect(result.current.ids.has(2)).toBe(true)
    act(() => result.current.toggle(q(1)))
    act(() => result.current.remove(2))
    expect(result.current.items).toEqual([])
    act(() => result.current.replace([q(3)]))
    act(() => result.current.clear())
    expect(result.current.items).toEqual([])
  })

  it('never lets a locked premium question in by toggling', () => {
    const { result } = renderHook(() => useSelection(1))
    act(() => result.current.toggle(locked))
    expect(result.current.items).toEqual([])
  })

  it('survives a remount (leaving the page, or a reload) for the same user', () => {
    const first = renderHook(() => useSelection(1))
    act(() => first.result.current.merge([q(1), q(2)]))
    first.unmount()

    const { result } = renderHook(() => useSelection(1))
    expect(result.current.items.map(it => it.id)).toEqual([1, 2])
  })

  it('does not hand one user another user\'s selection', () => {
    const first = renderHook(() => useSelection(1))
    act(() => first.result.current.merge([q(1)]))
    first.unmount()

    const { result } = renderHook(() => useSelection(2))
    expect(result.current.items).toEqual([])
  })

  it('is gone after clearStoredSelection (called on logout)', () => {
    const first = renderHook(() => useSelection(1))
    act(() => first.result.current.merge([q(1)]))
    first.unmount()

    clearStoredSelection()
    const { result } = renderHook(() => useSelection(1))
    expect(result.current.items).toEqual([])
  })
})

describe('useSelection while signed out', () => {
  it('leaves the stored Selection alone, for its owner signing back in after an expired session', () => {
    const first = renderHook(() => useSelection(1))
    act(() => first.result.current.merge([q(1)]))
    first.unmount()

    renderHook(() => useSelection(null)).unmount()

    const { result } = renderHook(() => useSelection(1))
    expect(result.current.items.map(it => it.id)).toEqual([1])
  })
})
