import { describe, it, expect, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import PartsEditor from './PartsEditor'
import { buildTopicLookup } from '../features/import/topicUtils'

const topics = [
  { id: 10, name: 'Algebra', topic_number: 1, subtopics: [{ id: 100, name: 'Linear Equations' }] },
  { id: 20, name: 'Geometry', topic_number: 2, subtopics: [] },
]
const lookup = buildTopicLookup(topics)

function setup(parts, overrides = {}) {
  const onChange = vi.fn()
  const topicList = { topics, lookup, refresh: vi.fn(), create: vi.fn(), ...overrides }
  render(<PartsEditor parts={parts} topicList={topicList} onChange={onChange} />)
  return { onChange, topicList, user: userEvent.setup() }
}

const partA = { label: '(a)', marks: 2, selected: [{ topic_id: 10, subtopic_id: 100 }] }
const partB = { label: '(b)', marks: 5, selected: [{ topic_id: 20, subtopic_id: null }] }

describe('PartsEditor rendering', () => {
  it('shows each part with its label, marks and topics', () => {
    setup([partA, partB])

    expect(screen.getByLabelText('Part 1 label')).toHaveValue('(a)')
    expect(screen.getByLabelText('Part 1 marks')).toHaveValue(2)
    expect(screen.getByLabelText('Part 2 label')).toHaveValue('(b)')
    expect(screen.getByText(/Linear Equations/)).toBeInTheDocument()
    expect(screen.getByText('T2: Geometry')).toBeInTheDocument()
  })

  it('shows the summed total', () => {
    setup([partA, partB])
    expect(screen.getByText('Total 7 marks')).toBeInTheDocument()
  })

  it('shows an em dash total when no part carries marks', () => {
    setup([{ label: '', marks: null, selected: [] }])
    expect(screen.getByText('Total —')).toBeInTheDocument()
  })
})

describe('PartsEditor deleted topics', () => {
  it('flags a chip whose topic or subtopic is no longer in the list', () => {
    setup([{ label: '(a)', marks: 1, selected: [{ topic_id: 99, subtopic_id: null }, { topic_id: 10, subtopic_id: 999 }] }])

    expect(screen.getAllByText('Deleted topic — remove or replace')).toHaveLength(2)
  })

  it('flags nothing while the list is still loading', () => {
    setup([{ label: '(a)', marks: 1, selected: [{ topic_id: 99, subtopic_id: null }] }], { topics: null, lookup: null })

    expect(screen.queryByText('Deleted topic — remove or replace')).not.toBeInTheDocument()
  })
})

describe('PartsEditor editing', () => {
  it('adds a blank part', async () => {
    const { onChange, user } = setup([partA])

    await user.click(screen.getByRole('button', { name: '+ Add part' }))

    expect(onChange).toHaveBeenCalledWith([partA, { label: '', marks: null, selected: [] }])
  })

  it('removes a part', async () => {
    const { onChange, user } = setup([partA, partB])

    await user.click(screen.getByLabelText('Remove part 1'))

    expect(onChange).toHaveBeenCalledWith([partB])
  })

  it('keeps one blank part when the last one is removed', async () => {
    const { onChange, user } = setup([partA])

    await user.click(screen.getByLabelText('Remove part 1'))

    expect(onChange).toHaveBeenCalledWith([{ label: '', marks: null, selected: [] }])
  })

  it('edits a part label', async () => {
    const { onChange, user } = setup([partA])

    await user.type(screen.getByLabelText('Part 1 label'), 'x')

    expect(onChange).toHaveBeenCalledWith([{ ...partA, label: '(a)x' }])
  })

  it('edits a part’s marks', async () => {
    const { onChange, user } = setup([{ label: '(a)', marks: null, selected: [] }])

    await user.type(screen.getByLabelText('Part 1 marks'), '3')

    expect(onChange).toHaveBeenCalledWith([{ label: '(a)', marks: 3, selected: [] }])
  })

  it('adds a topic to the part it was picked on, not the first part', async () => {
    const { onChange, user } = setup([partA, { label: '(b)', marks: 5, selected: [] }])

    // Second part's combobox.
    await user.click(screen.getAllByRole('textbox', { name: '' })[1])
    await user.click(screen.getByText('T2: Geometry'))

    expect(onChange).toHaveBeenCalledWith([
      partA,
      { label: '(b)', marks: 5, selected: [{ topic_id: 20, subtopic_id: null }] },
    ])
  })

  it('removes a topic from a part', async () => {
    const { onChange, user } = setup([partA])

    await user.click(screen.getByLabelText('Remove topic'))

    expect(onChange).toHaveBeenCalledWith([{ ...partA, selected: [] }])
  })

  it('lets the same subtopic be selected on two different parts', async () => {
    const { onChange, user } = setup([partA, { label: '(b)', marks: 5, selected: [] }])

    await user.click(screen.getAllByRole('textbox', { name: '' })[1])
    // Scope to the dropdown — "Linear Equations" also appears as part (a)'s chip.
    const option = screen.getAllByRole('listitem').find(li => /Linear Equations/.test(li.textContent))
    await user.click(option)

    expect(onChange).toHaveBeenCalledWith([
      partA,
      { label: '(b)', marks: 5, selected: [{ topic_id: 10, subtopic_id: 100 }] },
    ])
  })
})

describe('PartsEditor creating topics', () => {
  const partB = { label: '(b)', marks: 5, selected: [] }

  it('creates a topic from a part’s picker and adds it to that part', async () => {
    const create = vi.fn().mockResolvedValue({ topic_id: 30, subtopic_id: null })
    const { onChange, user } = setup([partA, partB], { create })

    await user.type(screen.getAllByRole('textbox', { name: '' })[1], 'Probability')
    await user.click(screen.getByText('+ Create "Probability"…'))
    await user.click(screen.getByRole('radio', { name: 'Topic' }))
    expect(screen.getByLabelText('Name')).toHaveValue('Probability')
    expect(screen.getByLabelText('Number')).toHaveValue(3)
    await user.click(screen.getByRole('button', { name: 'Create' }))

    expect(create).toHaveBeenCalledWith({ kind: 'topic', name: 'Probability', topic_number: 3 })
    expect(onChange).toHaveBeenCalledWith([partA, { ...partB, selected: [{ topic_id: 30, subtopic_id: null }] }])
  })

  it('creates a subtopic under the chosen topic', async () => {
    const create = vi.fn().mockResolvedValue({ topic_id: 20, subtopic_id: 201 })
    const { onChange, user } = setup([partB], { create })

    await user.type(screen.getByRole('textbox', { name: '' }), 'Circles')
    await user.click(screen.getByText('+ Create "Circles"…'))
    await user.selectOptions(screen.getByLabelText('Under'), 'T2: Geometry')
    await user.click(screen.getByRole('button', { name: 'Create' }))

    expect(create).toHaveBeenCalledWith({ kind: 'subtopic', topic_id: 20, name: 'Circles' })
    expect(onChange).toHaveBeenCalledWith([{ ...partB, selected: [{ topic_id: 20, subtopic_id: 201 }] }])
  })

  it('shows the server’s refusal and adds nothing', async () => {
    const create = vi.fn().mockRejectedValue(new Error('A topic named "Algebra" already exists'))
    const { onChange, user } = setup([partB], { create })

    await user.type(screen.getByRole('textbox', { name: '' }), 'algebra')
    await user.click(screen.getByText('+ Create "algebra"…'))
    await user.click(screen.getByRole('radio', { name: 'Topic' }))
    await user.click(screen.getByRole('button', { name: 'Create' }))

    expect(await screen.findByText('A topic named "Algebra" already exists')).toBeInTheDocument()
    expect(onChange).not.toHaveBeenCalled()
  })

  it('refreshes the topic list when a picker opens', async () => {
    const { topicList, user } = setup([partB])

    await user.click(screen.getByRole('textbox', { name: '' }))
    expect(topicList.refresh).toHaveBeenCalledTimes(1)
  })

  it('Enter on Cancel cancels rather than creating', async () => {
    const create = vi.fn()
    const { user } = setup([partB], { create })

    await user.type(screen.getByRole('textbox', { name: '' }), 'Circles')
    await user.click(screen.getByText('+ Create "Circles"…'))
    screen.getByRole('button', { name: 'Cancel' }).focus()
    await user.keyboard('{Enter}')

    expect(create).not.toHaveBeenCalled()
    expect(screen.queryByLabelText('Name')).not.toBeInTheDocument()
  })

  it('offers no create until the topic list has loaded', async () => {
    const { user } = setup([partB], { topics: null, lookup: null })

    await user.type(screen.getByRole('textbox', { name: '' }), 'Circles')
    expect(screen.queryByText('+ Create "Circles"…')).not.toBeInTheDocument()
  })

  it('keeps one create form open at a time, closing it on an outside click', async () => {
    const { user } = setup([partA, partB])

    await user.type(screen.getAllByRole('textbox', { name: '' })[1], 'Circles')
    await user.click(screen.getByText('+ Create "Circles"…'))
    await user.click(screen.getByText('Total 7 marks'))

    expect(screen.queryByLabelText('Name')).not.toBeInTheDocument()
  })
})
