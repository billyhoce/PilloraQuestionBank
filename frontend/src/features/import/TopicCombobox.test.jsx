import { describe, it, expect, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import TopicCombobox from './TopicCombobox'

const topics = [
  {
    id: 10,
    name: 'Algebra',
    topic_number: 1,
    subtopics: [{ id: 100, name: 'Linear Equations' }],
  },
  { id: 20, name: 'Geometry', topic_number: 2, subtopics: [] },
]

const option = (text) => screen.getAllByRole('listitem').find((li) => li.textContent === text)
const optionTexts = () => screen.queryAllByRole('listitem').map((li) => li.textContent)

describe('TopicCombobox options', () => {
  it('offers every topic on its own, with its T{n} prefix, before its subtopics', async () => {
    const user = userEvent.setup()
    render(<TopicCombobox topics={topics} selected={[]} onAdd={() => {}} />)

    await user.click(screen.getByRole('textbox'))
    expect(optionTexts()).toEqual([
      'T1: Algebra',
      'T1: Algebra » Linear Equations',
      'T2: Geometry',
    ])
  })

  it('picks the bare topic', async () => {
    const user = userEvent.setup()
    const onAdd = vi.fn()
    render(<TopicCombobox topics={topics} selected={[]} onAdd={onAdd} />)

    await user.click(screen.getByRole('textbox'))
    await user.click(option('T1: Algebra'))
    expect(onAdd).toHaveBeenCalledWith({ topic_id: 10, subtopic_id: null })
  })

  it('still filters by name keyword', async () => {
    const user = userEvent.setup()
    render(<TopicCombobox topics={topics} selected={[]} onAdd={() => {}} />)

    await user.type(screen.getByRole('textbox'), 'geo')
    expect(optionTexts()).toEqual(['T2: Geometry'])
  })
})

describe('TopicCombobox refresh', () => {
  it('asks for a fresh list each time the dropdown opens', async () => {
    const user = userEvent.setup()
    const onOpen = vi.fn()
    render(
      <>
        <TopicCombobox topics={topics} selected={[]} onAdd={() => {}} onOpen={onOpen} />
        <button type="button">elsewhere</button>
      </>,
    )

    await user.click(screen.getByRole('textbox'))
    await user.type(screen.getByRole('textbox'), 'al')
    expect(onOpen).toHaveBeenCalledTimes(1)

    await user.click(screen.getByRole('button', { name: 'elsewhere' }))
    await user.click(screen.getByRole('textbox'))
    expect(onOpen).toHaveBeenCalledTimes(2)
  })
})
