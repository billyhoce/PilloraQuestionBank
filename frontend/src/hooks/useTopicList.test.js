import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { renderHook, act, waitFor } from '@testing-library/react'

import { api } from '../api/client'
import useTopicList from './useTopicList'

const ALGEBRA = { id: 10, name: 'Algebra', topic_number: 1, subtopics: [] }
const GEOMETRY = { id: 20, name: 'Geometry', topic_number: 2, subtopics: [] }

function deferred() {
  let resolve, reject
  const promise = new Promise((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

beforeEach(() => {
  vi.spyOn(api.topics, 'list')
  vi.spyOn(api.topics, 'create')
  vi.spyOn(api.subtopics, 'create')
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('useTopicList loading', () => {
  it('loads the topics of the subject and stream', async () => {
    api.topics.list.mockResolvedValue([ALGEBRA])
    const { result } = renderHook(() => useTopicList(3, 4))

    await waitFor(() => expect(result.current.topics).toEqual([ALGEBRA]))
    expect(api.topics.list).toHaveBeenCalledWith(3, 4)
    expect(result.current.lookup.topicById.get(10).name).toBe('Algebra')
  })

  it('refresh picks up topics added elsewhere, one request at a time', async () => {
    api.topics.list.mockResolvedValueOnce([ALGEBRA])
    const { result } = renderHook(() => useTopicList(3, 4))
    await waitFor(() => expect(result.current.topics).toEqual([ALGEBRA]))

    const next = deferred()
    api.topics.list.mockReturnValue(next.promise)
    act(() => { result.current.refresh(); result.current.refresh() })
    expect(api.topics.list).toHaveBeenCalledTimes(2)
    // The old list stays on screen while the new one loads.
    expect(result.current.topics).toEqual([ALGEBRA])

    await act(async () => next.resolve([ALGEBRA, GEOMETRY]))
    expect(result.current.topics).toEqual([ALGEBRA, GEOMETRY])
  })

  it('keeps the old list when a refresh fails', async () => {
    api.topics.list.mockResolvedValueOnce([ALGEBRA])
    const { result } = renderHook(() => useTopicList(3, 4))
    await waitFor(() => expect(result.current.topics).toEqual([ALGEBRA]))

    api.topics.list.mockRejectedValueOnce(new Error('offline'))
    await act(async () => { await result.current.refresh() })
    expect(result.current.topics).toEqual([ALGEBRA])
  })

  it('reloads when the stream changes, ignoring a late answer for the old one', async () => {
    const old = deferred()
    api.topics.list.mockReturnValueOnce(old.promise).mockResolvedValueOnce([GEOMETRY])
    const { result, rerender } = renderHook(({ stream }) => useTopicList(3, stream), {
      initialProps: { stream: 4 },
    })

    rerender({ stream: 5 })
    await waitFor(() => expect(result.current.topics).toEqual([GEOMETRY]))
    expect(api.topics.list).toHaveBeenLastCalledWith(3, 5)

    await act(async () => old.resolve([ALGEBRA]))
    expect(result.current.topics).toEqual([GEOMETRY])
  })

  it('loads nothing until both subject and stream are known', () => {
    const { result } = renderHook(() => useTopicList(undefined, 4))
    expect(api.topics.list).not.toHaveBeenCalled()
    expect(result.current.topics).toBeNull()
  })
})

describe('useTopicList create', () => {
  async function loadedHook() {
    api.topics.list.mockResolvedValueOnce([ALGEBRA])
    const hook = renderHook(() => useTopicList(3, 4))
    await waitFor(() => expect(hook.result.current.topics).toEqual([ALGEBRA]))
    return hook
  }

  it('creates a topic in the subject and stream, then shows it in the list', async () => {
    const { result } = await loadedHook()
    // A refresh begun before the create must not stand in for the one after it.
    api.topics.list.mockReturnValueOnce(deferred().promise)
    act(() => { result.current.refresh() })
    api.topics.create.mockResolvedValue({ id: 20 })
    api.topics.list.mockResolvedValueOnce([ALGEBRA, GEOMETRY])

    let selection
    await act(async () => {
      selection = await result.current.create({ kind: 'topic', name: 'Geometry', topic_number: 2 })
    })

    expect(api.topics.create).toHaveBeenCalledWith({ subject_id: 3, stream_id: 4, name: 'Geometry', topic_number: 2 })
    expect(selection).toEqual({ topic_id: 20, subtopic_id: null })
    expect(result.current.topics).toEqual([ALGEBRA, GEOMETRY])
  })

  it('lists what it created even when the refetch after it fails', async () => {
    const { result } = await loadedHook()
    api.topics.create.mockResolvedValue({ id: 20, name: 'Geometry', topic_number: 2 })
    api.subtopics.create.mockResolvedValue({ id: 101, topic_id: 10, name: 'Indices' })
    api.topics.list.mockRejectedValue(new Error('offline'))

    await act(async () => {
      await result.current.create({ kind: 'topic', name: 'Geometry', topic_number: 2 })
      await result.current.create({ kind: 'subtopic', topic_id: 10, name: 'Indices' })
    })

    expect(result.current.lookup.topicById.has(20)).toBe(true)
    expect(result.current.lookup.subtopicById.get(101).name).toBe('Indices')
  })

  it('creates a subtopic under its topic', async () => {
    const { result } = await loadedHook()
    api.subtopics.create.mockResolvedValue({ id: 101, topic_id: 10 })
    api.topics.list.mockResolvedValueOnce([ALGEBRA])

    let selection
    await act(async () => {
      selection = await result.current.create({ kind: 'subtopic', topic_id: 10, name: 'Indices' })
    })

    expect(api.subtopics.create).toHaveBeenCalledWith({ topic_id: 10, name: 'Indices' })
    expect(selection).toEqual({ topic_id: 10, subtopic_id: 101 })
  })

  it('passes the server’s refusal on to the caller', async () => {
    const { result } = await loadedHook()
    api.topics.create.mockRejectedValue(new Error('A topic named "Algebra" already exists'))

    await expect(
      act(() => result.current.create({ kind: 'topic', name: 'Algebra', topic_number: 5 })),
    ).rejects.toThrow('A topic named "Algebra" already exists')
  })
})
