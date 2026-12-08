import { describe, it, expect } from 'vitest'
import {
  buildTopicLookup,
  emptyPart,
  partsFromApi,
  partsFromPayload,
  partsHaveMissingTopics,
  partsToPayload,
  partsTotalMarks,
  selectionsToAssignments,
} from './topicUtils'

describe('selectionsToAssignments', () => {
  it('groups subtopics under their topic', () => {
    expect(selectionsToAssignments([
      { topic_id: 1, subtopic_id: 11 },
      { topic_id: 1, subtopic_id: 12 },
      { topic_id: 2, subtopic_id: null },
    ])).toEqual([
      { topic_id: 1, subtopics: [{ subtopic_id: 11 }, { subtopic_id: 12 }] },
      { topic_id: 2, subtopics: [] },
    ])
  })
})

describe('partsFromApi', () => {
  it('maps the API shape onto the editor shape', () => {
    expect(partsFromApi([
      { part_order: 0, label: '(a)(i)', marks: 2, selections: [{ topic_id: 3, subtopic_id: 11 }] },
      { part_order: 1, label: '(b)', marks: null, selections: [] },
    ])).toEqual([
      { label: '(a)(i)', marks: 2, selected: [{ topic_id: 3, subtopic_id: 11 }] },
      { label: '(b)', marks: null, selected: [] },
    ])
  })

  it('yields one blank part when there are none', () => {
    expect(partsFromApi([])).toEqual([emptyPart()])
    expect(partsFromApi(undefined)).toEqual([emptyPart()])
  })

  it('defaults a missing label and marks rather than dropping the part', () => {
    expect(partsFromApi([{ selections: [] }])).toEqual([{ label: '', marks: null, selected: [] }])
  })
})

describe('partsToPayload', () => {
  it('emits label, marks and grouped topic assignments per part', () => {
    expect(partsToPayload([
      { label: '(a)', marks: 2, selected: [{ topic_id: 3, subtopic_id: 11 }] },
      { label: '(b)', marks: null, selected: [] },
    ])).toEqual([
      { label: '(a)', marks: 2, topic_assignments: [{ topic_id: 3, subtopics: [{ subtopic_id: 11 }] }] },
      { label: '(b)', marks: null, topic_assignments: [] },
    ])
  })

  it('round-trips through partsFromApi', () => {
    const api = [{ part_order: 0, label: '(a)', marks: 4, selections: [{ topic_id: 1, subtopic_id: null }] }]
    expect(partsToPayload(partsFromApi(api))).toEqual([
      { label: '(a)', marks: 4, topic_assignments: [{ topic_id: 1, subtopics: [] }] },
    ])
  })
})

describe('partsTotalMarks', () => {
  it('sums the marked parts', () => {
    expect(partsTotalMarks([{ marks: 2 }, { marks: 3 }, { marks: 5 }])).toBe(10)
  })

  it('ignores unmarked parts rather than treating them as zero', () => {
    expect(partsTotalMarks([{ marks: 8 }, { marks: null }])).toBe(8)
  })

  it('is null when no part carries marks, matching the backend SUM', () => {
    expect(partsTotalMarks([{ marks: null }, { marks: null }])).toBeNull()
    expect(partsTotalMarks([])).toBeNull()
  })
})

describe('partsHaveMissingTopics', () => {
  const lookup = buildTopicLookup([
    { id: 10, name: 'Algebra', topic_number: 1, subtopics: [{ id: 100, name: 'Indices' }] },
  ])
  const part = (selected) => ({ label: '', marks: null, selected })

  it('is false when every topic and subtopic is in the list', () => {
    expect(partsHaveMissingTopics([part([{ topic_id: 10, subtopic_id: null }, { topic_id: 10, subtopic_id: 100 }])], lookup)).toBe(false)
  })

  it('is true when a topic or a subtopic has gone', () => {
    expect(partsHaveMissingTopics([part([]), part([{ topic_id: 99, subtopic_id: null }])], lookup)).toBe(true)
    expect(partsHaveMissingTopics([part([{ topic_id: 10, subtopic_id: 999 }])], lookup)).toBe(true)
  })

  it('is false while the list is loading', () => {
    expect(partsHaveMissingTopics([part([{ topic_id: 99, subtopic_id: null }])], null)).toBe(false)
  })
})

describe('partsFromPayload', () => {
  it('turns saved parts back into the editor shape, one selection per subtopic or bare topic', () => {
    expect(partsFromPayload([
      { label: '(a)', marks: 2, topic_assignments: [{ topic_id: 1, subtopics: [{ subtopic_id: 11 }, { subtopic_id: 12 }] }, { topic_id: 2, subtopics: [] }] },
      { label: '(b)', marks: null, topic_assignments: [] },
    ])).toEqual([
      { label: '(a)', marks: 2, selected: [{ topic_id: 1, subtopic_id: 11 }, { topic_id: 1, subtopic_id: 12 }, { topic_id: 2, subtopic_id: null }] },
      { label: '(b)', marks: null, selected: [] },
    ])
  })

  it('round-trips with partsToPayload', () => {
    const payload = [{ label: '', marks: 4, topic_assignments: [{ topic_id: 3, subtopics: [{ subtopic_id: 30 }] }] }]
    expect(partsToPayload(partsFromPayload(payload))).toEqual(payload)
  })

  it('gives one blank part for nothing saved', () => {
    expect(partsFromPayload([])).toEqual([emptyPart()])
    expect(partsFromPayload(undefined)).toEqual([emptyPart()])
  })
})
