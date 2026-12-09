import { describe, it, expect, vi, beforeEach } from 'vitest'
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import BrowsePage from './BrowsePage'
import { api } from '../api/client'

vi.mock('../api/client', () => {
  const list = vi.fn().mockResolvedValue([])
  return {
    api: {
      levels: { list },
      streams: { list },
      subjects: { list },
      schools: { list },
      examTypes: { list },
      schoolLevels: { list },
      tags: { list: vi.fn().mockResolvedValue([]) },
      topics: { list: vi.fn().mockResolvedValue([]) },
      papers: { years: vi.fn().mockResolvedValue([]) },
      questions: { list: vi.fn(), get: vi.fn() },
      generationConfig: { get: vi.fn(), update: vi.fn() },
      coverTitles: { list: vi.fn(), create: vi.fn(), update: vi.fn(), delete: vi.fn() },
      generate: {
        select: vi.fn(),
        paper: vi.fn(),
      },
    },
  }
})

// The page reads the viewer's role from useAuth to decide which cover controls
// to render; swap the role per test via this mutable auth state.
const authState = vi.hoisted(() => ({ user: { id: 1, role: 'public' } }))
vi.mock('../context/AuthContext', () => ({ useAuth: () => authState }))

// The TipTap editor doesn't run reliably under jsdom; these tests target the
// page's request behavior, so stand in a plain textarea with the same contract.
// The page renders four of these (body, instructions, header, footer), so the
// stand-in must carry each one's label.
vi.mock('../components/generate/RichTextEditor', () => ({
  default: ({ value, onChange, label }) => (
    <textarea
      aria-label={label}
      value={value ?? ''}
      onChange={e => onChange(e.target.value)}
    />
  ),
}))

const CONFIG = {
  titles: [
    { id: 1, name: 'Topical Worksheets' },
    { id: 2, name: 'Revision Pack' },
  ],
  subtitle1_placeholder: 'eg) subtitle 1',
  subtitle2_placeholder: 'eg) subtitle 2',
  cover_body: '<p>Dear students,</p><p>Practise well.</p>',
  header_text: 'Config header',
  additional_instructions: 'Config instructions',
  footer_text: 'Config footer',
}

const item = {
  id: 1,
  question_number: 3,
  marks: 5,
  first_page_url: null,
  paper_info: { school_name: 'Raffles Institution', year: 2024, exam_type_name: 'EOY', paper_number: '1' },
  topics: [],
}

// The Generate a paper panel lives on the Question Bank page, closed by
// default; render the page as a signed-in user and open it.
async function renderPage({ open = true } = {}) {
  const user = userEvent.setup()
  render(
    <MemoryRouter>
      <BrowsePage />
    </MemoryRouter>
  )
  if (open) await user.click(await screen.findByRole('button', { name: /generate a paper/i }))
  return user
}

beforeEach(() => sessionStorage.clear())

async function renderWithSelectedItem() {
  const user = userEvent.setup()
  await renderPage()
  // Add the sole listed question to the Selection.
  await user.click(await screen.findByRole('button', { name: /\+ add/i }))
  return user
}

describe('Generate panel: PDF output mode (non-admin)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    authState.user = { id: 1, role: 'public' }
    api.questions.list.mockResolvedValue({ items: [item], total: 1 })
    api.generationConfig.get.mockResolvedValue(CONFIG)
    api.generate.paper.mockResolvedValue(new Blob(['%PDF'], { type: 'application/pdf' }))
    globalThis.URL.createObjectURL = vi.fn(() => 'blob:fake')
    globalThis.URL.revokeObjectURL = vi.fn()
  })

  it('makes a single combined request with only the user-editable fields', async () => {
    const user = await renderWithSelectedItem()
    // Wait for the config to land so the payload is deterministic.
    await screen.findByRole('option', { name: 'Topical Worksheets' })
    await user.click(screen.getByRole('button', { name: /generate pdf/i }))
    await waitFor(() => expect(api.generate.paper).toHaveBeenCalledTimes(1))
    // Body, header, footer, and include_cover are server-side presets for
    // non-admins, so the request carries none of them.
    expect(api.generate.paper).toHaveBeenCalledWith({
      question_ids: [1],
      variant: 'combined',
      cover_title: 'Topical Worksheets',
      cover_subtitle1: '',
      cover_subtitle2: '',
    })
  })

  it('makes separate question and answer requests when selected', async () => {
    const user = await renderWithSelectedItem()
    await user.click(screen.getByRole('radio', { name: /separate question & answer/i }))
    await user.click(screen.getByRole('button', { name: /generate pdf/i }))
    await waitFor(() => expect(api.generate.paper).toHaveBeenCalledTimes(2))
    const variants = api.generate.paper.mock.calls.map(([body]) => body.variant)
    expect(variants).toEqual(['question', 'answer'])
  })

  it('omits the cover title when the config fetch fails', async () => {
    api.generationConfig.get.mockRejectedValue(new Error('network'))
    const user = await renderWithSelectedItem()
    await user.click(screen.getByRole('button', { name: /generate pdf/i }))
    await waitFor(() => expect(api.generate.paper).toHaveBeenCalledTimes(1))
    const [body] = api.generate.paper.mock.calls[0]
    // No title sent — the server falls back to the first configured title.
    expect(body).not.toHaveProperty('cover_title')
    expect(body).not.toHaveProperty('cover_body')
    expect(body).not.toHaveProperty('include_cover')
  })
})

describe('Generate panel: cover controls (non-admin)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    authState.user = { id: 1, role: 'public' }
    api.questions.list.mockResolvedValue({ items: [item], total: 1 })
    api.generationConfig.get.mockResolvedValue(CONFIG)
  })

  it('offers a title dropdown of configured titles, defaulting to the first', async () => {
    await renderPage()
    const select = await screen.findByRole('combobox', { name: /title/i })
    await screen.findByRole('option', { name: 'Topical Worksheets' })
    expect(select).toHaveValue('Topical Worksheets')
    // Only the configured titles — no free-text ("Custom…") escape hatch.
    expect(screen.queryByRole('option', { name: /custom/i })).not.toBeInTheDocument()
  })

  it('shows the configured subtitle placeholders and hides admin-only controls', async () => {
    await renderPage()
    expect(await screen.findByPlaceholderText('eg) subtitle 1')).toBeInTheDocument()
    expect(screen.getByPlaceholderText('eg) subtitle 2')).toBeInTheDocument()
    // Cover is always included: no toggle, and no body/header/footer editors.
    expect(screen.queryByRole('checkbox', { name: /include cover page/i })).not.toBeInTheDocument()
    expect(screen.queryByLabelText(/cover letter \/ message/i)).not.toBeInTheDocument()
    expect(screen.queryByLabelText(/header \/ instructions/i)).not.toBeInTheDocument()
    expect(screen.queryByLabelText(/^header/i)).not.toBeInTheDocument()
    expect(screen.queryByLabelText(/footer/i)).not.toBeInTheDocument()
  })

  it('disables the title dropdown when no titles are configured', async () => {
    api.generationConfig.get.mockResolvedValue({ ...CONFIG, titles: [] })
    await renderPage()
    await waitFor(() => expect(api.generationConfig.get).toHaveBeenCalled())
    const select = await screen.findByRole('combobox', { name: /title/i })
    await waitFor(() => expect(select).toBeDisabled())
  })
})

describe('Generate panel: cover controls (admin)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    authState.user = { id: 9, role: 'admin' }
    api.questions.list.mockResolvedValue({ items: [item], total: 1 })
    api.generationConfig.get.mockResolvedValue(CONFIG)
    api.generate.paper.mockResolvedValue(new Blob(['%PDF'], { type: 'application/pdf' }))
    globalThis.URL.createObjectURL = vi.fn(() => 'blob:fake')
    globalThis.URL.revokeObjectURL = vi.fn()
  })

  it('uses every preset by default, with no override editors showing', async () => {
    await renderPage()
    await screen.findByRole('option', { name: 'Topical Worksheets' })
    for (const name of [/cover body: use preset/i, /additional instructions: use preset/i,
      /header: use preset/i, /footer: use preset/i]) {
      expect(screen.getByRole('checkbox', { name })).toBeChecked()
    }
    expect(screen.queryByLabelText(/cover letter \/ message/i)).not.toBeInTheDocument()
    expect(screen.queryByLabelText(/^header$/i)).not.toBeInTheDocument()
    expect(screen.queryByLabelText(/^footer$/i)).not.toBeInTheDocument()
    expect(screen.getByRole('checkbox', { name: /include cover page/i })).toBeChecked()
  })

  it('leaves preset fields out of the request so the server applies the saved presets', async () => {
    const user = await renderWithSelectedItem()
    await screen.findByRole('option', { name: 'Topical Worksheets' })
    await user.click(screen.getByRole('button', { name: /generate pdf/i }))
    await waitFor(() => expect(api.generate.paper).toHaveBeenCalledTimes(1))
    expect(api.generate.paper).toHaveBeenCalledWith({
      question_ids: [1],
      variant: 'combined',
      include_cover: true,
      cover_title: 'Topical Worksheets',
      cover_subtitle1: '',
      cover_subtitle2: '',
    })
  })

  it('unticking a preset opens its editor filled with the preset, and sends the override', async () => {
    const user = await renderWithSelectedItem()
    await screen.findByRole('option', { name: 'Topical Worksheets' })
    await user.click(screen.getByRole('checkbox', { name: /header: use preset/i }))
    const header = screen.getByLabelText(/^header$/i)
    expect(header).toHaveValue('Config header')
    await user.clear(header)
    await user.type(header, 'My school')
    await user.click(screen.getByRole('button', { name: /generate pdf/i }))
    await waitFor(() => expect(api.generate.paper).toHaveBeenCalledTimes(1))
    const [body] = api.generate.paper.mock.calls[0]
    expect(body.header_text).toBe('My school')
    expect(body).not.toHaveProperty('footer_text')
  })

  it('an emptied override is sent as empty, not as the preset', async () => {
    const user = await renderWithSelectedItem()
    await screen.findByRole('option', { name: 'Topical Worksheets' })
    await user.click(screen.getByRole('checkbox', { name: /footer: use preset/i }))
    await user.clear(screen.getByLabelText(/^footer$/i))
    await user.click(screen.getByRole('button', { name: /generate pdf/i }))
    await waitFor(() => expect(api.generate.paper).toHaveBeenCalledTimes(1))
    expect(api.generate.paper.mock.calls[0][0].footer_text).toBe('')
  })

  it('re-ticking uses the preset again but keeps the edits for next time', async () => {
    const user = await renderWithSelectedItem()
    await screen.findByRole('option', { name: 'Topical Worksheets' })
    const useCoverPreset = screen.getByRole('checkbox', { name: /cover body: use preset/i })
    await user.click(useCoverPreset)
    const editor = screen.getByLabelText(/cover letter \/ message/i)
    await user.clear(editor)
    await user.type(editor, 'My letter')
    await user.click(useCoverPreset)
    expect(screen.queryByLabelText(/cover letter \/ message/i)).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: /generate pdf/i }))
    await waitFor(() => expect(api.generate.paper).toHaveBeenCalledTimes(1))
    expect(api.generate.paper.mock.calls[0][0]).not.toHaveProperty('cover_body')

    await user.click(useCoverPreset)
    expect(screen.getByLabelText(/cover letter \/ message/i)).toHaveValue('My letter')
  })

  it('unticking before the config loads shows the preset once it arrives', async () => {
    let resolveConfig
    api.generationConfig.get.mockReturnValue(new Promise(r => { resolveConfig = r }))
    const user = userEvent.setup()
    await renderPage()
    await user.click(await screen.findByRole('checkbox', { name: /header: use preset/i }))
    resolveConfig(CONFIG)
    await waitFor(() => expect(screen.getByLabelText(/^header$/i)).toHaveValue('Config header'))
  })

  it('separate mode sends an instructions override only on the question request', async () => {
    const user = await renderWithSelectedItem()
    await screen.findByRole('option', { name: 'Topical Worksheets' })
    await user.click(screen.getByRole('checkbox', { name: /additional instructions: use preset/i }))
    await user.click(screen.getByRole('radio', { name: /separate question & answer/i }))
    await user.click(screen.getByRole('button', { name: /generate pdf/i }))
    await waitFor(() => expect(api.generate.paper).toHaveBeenCalledTimes(2))
    const [[questionBody], [answerBody]] = api.generate.paper.mock.calls
    expect(questionBody.variant).toBe('question')
    expect(questionBody.additional_instructions).toBe('Config instructions')
    expect(answerBody.variant).toBe('answer')
    expect(answerBody.additional_instructions).toBe('')
  })

  it('allows a free-text title via the Custom… option', async () => {
    const user = await renderWithSelectedItem()
    await screen.findByRole('option', { name: 'Topical Worksheets' })
    await user.selectOptions(screen.getByRole('combobox', { name: /title/i }), 'Custom…')
    await user.type(screen.getByPlaceholderText('Custom title'), 'My Own Title')
    await user.click(screen.getByRole('button', { name: /generate pdf/i }))
    await waitFor(() => expect(api.generate.paper).toHaveBeenCalledTimes(1))
    const [body] = api.generate.paper.mock.calls[0]
    expect(body.cover_title).toBe('My Own Title')
  })

  it('can generate without a cover page', async () => {
    const user = await renderWithSelectedItem()
    await screen.findByRole('option', { name: 'Topical Worksheets' })
    await user.click(screen.getByRole('checkbox', { name: /include cover page/i }))
    await user.click(screen.getByRole('button', { name: /generate pdf/i }))
    await waitFor(() => expect(api.generate.paper).toHaveBeenCalledTimes(1))
    const [body] = api.generate.paper.mock.calls[0]
    expect(body.include_cover).toBe(false)
  })
})

describe('Generate panel: autocreate target & algorithm', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    authState.user = { id: 1, role: 'public' }
    api.questions.list.mockResolvedValue({ items: [item], total: 1 })
    api.generationConfig.get.mockResolvedValue(CONFIG)
    api.generate.select.mockResolvedValue({ items: [item], total_marks: 5, count: 1, exact: true, warning: null })
  })

  it('sends target_type "count" and algorithm "random" by default', async () => {
    const user = userEvent.setup()
    await renderPage()
    await user.type(await screen.findByLabelText(/number of questions/i), '5')
    await user.click(screen.getByRole('button', { name: /autocreate paper/i }))
    await waitFor(() => expect(api.generate.select).toHaveBeenCalledTimes(1))
    const [body] = api.generate.select.mock.calls[0]
    expect(body.target_type).toBe('count')
    expect(body.target_value).toBe(5)
    expect(body.algorithm).toBe('random')
  })

  it('sends target_type "marks" and algorithm "in-order" when chosen', async () => {
    const user = userEvent.setup()
    await renderPage()
    await user.selectOptions(await screen.findByLabelText(/select by/i), 'marks')
    await user.click(screen.getByRole('radio', { name: /^in-order$/i }))
    await user.type(screen.getByLabelText(/target marks/i), '20')
    await user.click(screen.getByRole('button', { name: /autocreate paper/i }))
    await waitFor(() => expect(api.generate.select).toHaveBeenCalledTimes(1))
    const [body] = api.generate.select.mock.calls[0]
    expect(body.target_type).toBe('marks')
    expect(body.target_value).toBe(20)
    expect(body.algorithm).toBe('in-order')
  })

  it('sends the Tags filter in the select payload', async () => {
    api.tags.list.mockResolvedValueOnce([{ id: 7, name: 'Challenging' }])
    const user = userEvent.setup()
    await renderPage()
    await user.click(await screen.findByPlaceholderText(/filter by tag/i))
    await user.click(await screen.findByText('Challenging'))
    await user.type(screen.getByLabelText(/number of questions/i), '5')
    await user.click(screen.getByRole('button', { name: /autocreate paper/i }))
    await waitFor(() => expect(api.generate.select).toHaveBeenCalledTimes(1))
    const [body] = api.generate.select.mock.calls[0]
    expect(body.filters.tag_ids).toEqual([7])
  })
})

describe('Generate panel: Select All', () => {
  const itemB = { ...item, id: 2, question_number: 4 }

  beforeEach(() => {
    vi.clearAllMocks()
    authState.user = { id: 1, role: 'public' }
    api.generationConfig.get.mockResolvedValue(CONFIG)
  })

  it('adds matching questions to the Selection', async () => {
    const user = userEvent.setup()
    api.questions.list.mockResolvedValue({ items: [item, itemB], total: 2 })
    await renderPage()
    await user.click(await screen.findByRole('button', { name: /select all/i }))
    await waitFor(() => expect(screen.getByRole('heading', { name: /selection \(2\)/i })).toBeInTheDocument())
    expect(screen.getByText(/added 2 questions/i)).toBeInTheDocument()
  })

  it('warns when there are more matches than the limit', async () => {
    const user = userEvent.setup()
    api.questions.list.mockResolvedValue({ items: [item, itemB], total: 120 })
    await renderPage()
    await user.click(await screen.findByRole('button', { name: /select all/i }))
    await waitFor(() => expect(screen.getByText(/select all limit/i)).toBeInTheDocument())
  })

  it('excludes a locked (premium) item from the Selection', async () => {
    const user = userEvent.setup()
    const lockedItem = { ...itemB, locked: true }
    api.questions.list.mockResolvedValue({ items: [item, lockedItem], total: 2 })
    await renderPage()
    await user.click(await screen.findByRole('button', { name: /select all/i }))
    // Only the unlocked item lands in the Selection; the premium one is reported as skipped.
    await waitFor(() => expect(screen.getByRole('heading', { name: /selection \(1\)/i })).toBeInTheDocument())
    expect(screen.getByText(/1 premium skipped/i)).toBeInTheDocument()
  })
})

describe('Generate panel: premium generate guard', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    authState.user = { id: 1, role: 'public' }
    api.questions.list.mockResolvedValue({ items: [item], total: 1 })
    api.generationConfig.get.mockResolvedValue(CONFIG)
  })

  it('a locked question cannot be added to the Selection (shows Subscribe, not Add)', async () => {
    // isLocked is deterministic per item, so a locked question never exposes an
    // Add control — the belt-and-braces guard against generating with premium
    // content. Select All also skips it, so a locked item cannot reach the Selection.
    const lockedItem = { ...item, locked: true }
    api.questions.list.mockResolvedValue({ items: [lockedItem], total: 1 })
    await renderPage()
    expect(await screen.findByRole('link', { name: /subscribe/i })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /\+ add/i })).not.toBeInTheDocument()
  })

  it('points a locked question at the plan for its school level', async () => {
    const lockedItem = {
      ...item,
      locked: true,
      paper_info: { ...item.paper_info, school_level_name: 'Primary' },
    }
    api.questions.list.mockResolvedValue({ items: [lockedItem], total: 1 })
    await renderPage()
    const cta = await screen.findByRole('link', { name: /Primary premium/i })
    expect(cta).toHaveAttribute('href', '/subscribe?school_level=Primary')
  })

  it('maps a 403 from generate to the premium warning and shows no crash notice', async () => {
    const user = await renderWithSelectedItem()
    await screen.findByRole('option', { name: 'Topical Worksheets' })
    // /generate/paper has no admin gate — a 403 there is always the premium block.
    api.generate.paper.mockRejectedValue({ status: 403, message: 'Premium content requires a premium subscription' })
    await user.click(screen.getByRole('button', { name: /generate pdf/i }))
    await waitFor(() =>
      expect(screen.getByText(/includes premium questions/i)).toBeInTheDocument()
    )
  })
})

describe('Generate panel: generation settings popup', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    authState.user = { id: 9, role: 'admin' }
    api.questions.list.mockResolvedValue({ items: [item], total: 1 })
    api.generationConfig.get.mockResolvedValue(CONFIG)
  })

  it('is offered to admins only', async () => {
    authState.user = { id: 1, role: 'public' }
    await renderPage()
    await screen.findByRole('option', { name: 'Topical Worksheets' })
    expect(screen.queryByRole('button', { name: /settings/i })).not.toBeInTheDocument()
  })

  it('opens with the cover titles and the saved presets', async () => {
    const user = await renderPage()
    await screen.findByRole('option', { name: 'Topical Worksheets' })
    await user.click(screen.getByRole('button', { name: /settings/i }))
    const dialog = screen.getByRole('dialog', { name: 'Generation settings' })
    expect(within(dialog).getByText('Revision Pack')).toBeInTheDocument()
    expect(within(dialog).getByLabelText('Subtitle 1 placeholder')).toHaveValue('eg) subtitle 1')
    expect(within(dialog).getByLabelText('Cover body')).toHaveValue(CONFIG.cover_body)
    expect(within(dialog).getByLabelText('Footer')).toHaveValue('Config footer')
  })

  it('saves the presets, closes, and the Generate form picks them up', async () => {
    api.generationConfig.update.mockImplementation(async body => ({ ...CONFIG, ...body }))
    const user = await renderPage()
    await screen.findByRole('option', { name: 'Topical Worksheets' })
    await user.click(screen.getByRole('button', { name: /settings/i }))
    const dialog = screen.getByRole('dialog', { name: 'Generation settings' })
    const placeholder = within(dialog).getByLabelText('Subtitle 1 placeholder')
    await user.clear(placeholder)
    await user.type(placeholder, 'e.g. Sec 4 Physics')
    await user.click(within(dialog).getByRole('button', { name: /save presets/i }))

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(api.generationConfig.update).toHaveBeenCalledWith(
      expect.objectContaining({ subtitle1_placeholder: 'e.g. Sec 4 Physics', footer_text: 'Config footer' })
    )
    expect(screen.getByPlaceholderText('e.g. Sec 4 Physics')).toBeInTheDocument()
  })

  it('puts a newly added cover title in the Generate form', async () => {
    const added = [...CONFIG.titles, { id: 3, name: 'Exam Drill' }]
    api.coverTitles.create.mockResolvedValue({ id: 3, name: 'Exam Drill' })
    api.coverTitles.list.mockResolvedValue(added)
    const user = await renderPage()
    await screen.findByRole('option', { name: 'Topical Worksheets' })
    await user.click(screen.getByRole('button', { name: /settings/i }))
    await user.click(screen.getByRole('button', { name: /add cover title/i }))
    const nameDialog = screen.getByRole('dialog', { name: /cover title/i })
    await user.type(within(nameDialog).getByRole('textbox'), 'Exam Drill')
    await user.click(within(nameDialog).getByRole('button', { name: /save/i }))

    await waitFor(() => expect(api.coverTitles.create).toHaveBeenCalledWith('Exam Drill'))
    await user.click(within(screen.getByRole('dialog', { name: 'Generation settings' })).getByRole('button', { name: /cancel/i }))
    expect(await screen.findByRole('option', { name: 'Exam Drill' })).toBeInTheDocument()
  })

  it('an unedited override follows a preset save; an edited one is kept', async () => {
    api.generationConfig.update.mockImplementation(async body => ({ ...CONFIG, ...body }))
    api.generate.paper.mockResolvedValue(new Blob(['%PDF'], { type: 'application/pdf' }))
    globalThis.URL.createObjectURL = vi.fn(() => 'blob:fake')
    globalThis.URL.revokeObjectURL = vi.fn()
    const user = userEvent.setup()
    await renderPage()
    await user.click(await screen.findByRole('button', { name: /\+ add/i }))
    await screen.findByRole('option', { name: 'Topical Worksheets' })
    await user.click(screen.getByRole('checkbox', { name: /header: use preset/i }))
    await user.click(screen.getByRole('checkbox', { name: /footer: use preset/i }))
    const footer = screen.getByLabelText(/^footer$/i)
    await user.clear(footer)
    await user.type(footer, 'My footer')

    await user.click(screen.getByRole('button', { name: /settings/i }))
    const dialog = screen.getByRole('dialog', { name: 'Generation settings' })
    for (const [label, text] of [['Header', 'New header'], ['Footer', 'New footer']]) {
      const editor = within(dialog).getByLabelText(label)
      await user.clear(editor)
      await user.type(editor, text)
    }
    await user.click(within(dialog).getByRole('button', { name: /save presets/i }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())

    expect(screen.getByLabelText(/^header$/i)).toHaveValue('New header')
    expect(screen.getByLabelText(/^footer$/i)).toHaveValue('My footer')
    await user.click(screen.getByRole('button', { name: /generate pdf/i }))
    await waitFor(() => expect(api.generate.paper).toHaveBeenCalledTimes(1))
    expect(api.generate.paper.mock.calls[0][0]).toMatchObject({ header_text: 'New header', footer_text: 'My footer' })
  })

  it('switches to a custom title when the last cover title is deleted', async () => {
    api.coverTitles.delete.mockResolvedValue(null)
    api.coverTitles.list.mockResolvedValue([])
    api.generationConfig.get.mockResolvedValue({ ...CONFIG, titles: [CONFIG.titles[0]] })
    const user = await renderPage()
    await screen.findByRole('option', { name: 'Topical Worksheets' })
    await user.click(screen.getByRole('button', { name: /settings/i }))
    const dialog = screen.getByRole('dialog', { name: 'Generation settings' })
    await user.click(within(dialog).getByRole('button', { name: /delete/i }))
    const confirmDelete = screen.getByRole('dialog', { name: /confirm delete/i })
    await user.click(within(confirmDelete).getByRole('button', { name: /delete/i }))
    await waitFor(() => expect(api.coverTitles.delete).toHaveBeenCalledWith(1))
    await user.click(within(dialog).getByRole('button', { name: /cancel/i }))
    expect(await screen.findByPlaceholderText('Custom title')).toBeInTheDocument()
  })

  it('cannot be closed while the presets are saving', async () => {
    api.generationConfig.update.mockReturnValue(new Promise(() => {}))
    const user = await renderPage()
    await screen.findByRole('option', { name: 'Topical Worksheets' })
    await user.click(screen.getByRole('button', { name: /settings/i }))
    const dialog = screen.getByRole('dialog', { name: 'Generation settings' })
    await user.click(within(dialog).getByRole('button', { name: /save presets/i }))
    await user.keyboard('{Escape}')
    await user.click(screen.getByRole('button', { name: 'Close' }))
    expect(screen.getByRole('dialog', { name: 'Generation settings' })).toBeInTheDocument()
  })

  it('stays open and shows the error when saving fails', async () => {
    api.generationConfig.update.mockRejectedValue({ message: 'Admin access required.' })
    const user = await renderPage()
    await screen.findByRole('option', { name: 'Topical Worksheets' })
    await user.click(screen.getByRole('button', { name: /settings/i }))
    const dialog = screen.getByRole('dialog', { name: 'Generation settings' })
    await user.click(within(dialog).getByRole('button', { name: /save presets/i }))
    expect(await within(dialog).findByText(/admin access required/i)).toBeInTheDocument()
    expect(screen.getByRole('dialog', { name: 'Generation settings' })).toBeInTheDocument()
  })

  it('asks before discarding unsaved preset edits', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
    const user = await renderPage()
    await screen.findByRole('option', { name: 'Topical Worksheets' })
    await user.click(screen.getByRole('button', { name: /settings/i }))
    const dialog = screen.getByRole('dialog', { name: 'Generation settings' })
    await user.type(within(dialog).getByLabelText('Footer'), ' edited')

    await user.keyboard('{Escape}')
    expect(confirm).toHaveBeenCalledTimes(1)
    expect(screen.getByRole('dialog', { name: 'Generation settings' })).toBeInTheDocument()

    confirm.mockReturnValue(true)
    await user.click(within(dialog).getByRole('button', { name: /cancel/i }))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(api.generationConfig.update).not.toHaveBeenCalled()
    confirm.mockRestore()
  })

  it('closes without asking when nothing was edited', async () => {
    const confirm = vi.spyOn(window, 'confirm')
    const user = await renderPage()
    await screen.findByRole('option', { name: 'Topical Worksheets' })
    await user.click(screen.getByRole('button', { name: /settings/i }))
    await user.click(screen.getByRole('button', { name: 'Close' }))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(confirm).not.toHaveBeenCalled()
    confirm.mockRestore()
  })
})

describe('Question Bank generate panel toggle', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    authState.user = { id: 1, role: 'public' }
    api.questions.list.mockResolvedValue({ items: [item], total: 1 })
    api.generationConfig.get.mockResolvedValue(CONFIG)
  })

  it('shows signed-out visitors the plain Question Bank: no generate button, no + Add, no Select All', async () => {
    authState.user = null
    render(
      <MemoryRouter>
        <BrowsePage />
      </MemoryRouter>
    )
    expect(await screen.findByText(/Raffles Institution/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /generate a paper/i })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /\+ add/i })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /select all/i })).not.toBeInTheDocument()
    expect(api.generationConfig.get).not.toHaveBeenCalled()
  })

  it('starts closed, but questions can be added while browsing and the button counts them', async () => {
    const user = await renderPage({ open: false })
    const toggle = screen.getByRole('button', { name: /generate a paper/i })
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByRole('button', { name: /generate pdf/i })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /select all/i })).not.toBeInTheDocument()

    await user.click(await screen.findByRole('button', { name: /\+ add/i }))
    expect(screen.getByRole('button', { name: 'Generate a paper (1)' })).toBeInTheDocument()
  })

  it('opens to the panel and Select All, and closes again', async () => {
    const user = await renderPage()
    expect(screen.getByRole('button', { name: /generate a paper/i })).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByRole('button', { name: /generate pdf/i })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /select all/i })).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: /close generate panel/i }))
    expect(screen.queryByRole('button', { name: /generate pdf/i })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /select all/i })).not.toBeInTheDocument()
  })

  it('closes on Escape, like a drawer', async () => {
    const user = await renderPage()
    await user.keyboard('{Escape}')
    expect(screen.getByRole('button', { name: /generate a paper/i })).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByRole('button', { name: /generate pdf/i })).not.toBeInTheDocument()
  })

  it('keeps cover fields typed into the panel when it is closed and reopened', async () => {
    const user = await renderPage()
    await user.type(await screen.findByPlaceholderText('eg) subtitle 1'), 'Term 3')
    const toggle = screen.getByRole('button', { name: /generate a paper/i })
    await user.click(toggle)
    await user.click(toggle)
    expect(screen.getByPlaceholderText('eg) subtitle 1')).toHaveValue('Term 3')
  })

  it('keeps the Selection after leaving the page and coming back', async () => {
    const user = await renderPage({ open: false })
    await user.click(await screen.findByRole('button', { name: /\+ add/i }))
    cleanup()

    await renderPage()
    expect(screen.getByRole('button', { name: 'Generate a paper (1)' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Selection (1)' })).toBeInTheDocument()
  })
})

describe('Question Bank generate panel and question detail', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    authState.user = { id: 1, role: 'public' }
    api.questions.list.mockResolvedValue({ items: [item], total: 1 })
    api.generationConfig.get.mockResolvedValue(CONFIG)
  })

  it('Escape in an open question detail closes the detail, not the panel', async () => {
    api.questions.get.mockResolvedValue({ ...item, question_pages: [], answer_pages: [], tags: [], parts: [] })
    const user = await renderPage()
    await user.click(screen.getByRole('button', { name: 'No preview' }))
    expect(await screen.findByRole('dialog', { name: 'Question detail' })).toBeInTheDocument()
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('dialog', { name: 'Question detail' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: /generate a paper/i })).toHaveAttribute('aria-expanded', 'true')
  })
})
