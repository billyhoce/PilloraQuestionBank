import { useCallback, useEffect, useMemo, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { api } from '../api/client'
import { useAuth } from '../context/AuthContext'
import { filtersToListArgs, useQuestionSearch } from '../hooks/useQuestionSearch'
import { useSelection } from '../hooks/useSelection'
import FilterBar from '../components/browse/FilterBar'
import QuestionCard from '../components/browse/QuestionCard'
import QuestionDetailModal from '../components/browse/QuestionDetailModal'
import GeneratePanel from '../components/generate/GeneratePanel'
import Spinner from '../components/Spinner'
import ErrorBanner from '../components/ErrorBanner'
import { isLocked } from '../utils/premium'

const SINGLE_KEYS = ['level_id', 'stream_id', 'subject_id', 'school_id', 'exam_type_id', 'year', 'paper_number']

// Max questions the "Select All" button adds in one click.
const SELECT_ALL_LIMIT = 50

function filtersFromParams(params) {
  return {
    level_id: params.get('level_id') || '',
    stream_id: params.get('stream_id') || '',
    subject_id: params.get('subject_id') || '',
    school_id: params.get('school_id') || '',
    exam_type_id: params.get('exam_type_id') || '',
    year: params.get('year') || '',
    paper_number: params.get('paper_number') || '',
    topic_ids: params.getAll('topic_ids').map(v => Number(v)).filter(n => Number.isFinite(n)),
    exclusive: params.get('exclusive') === '1',
    tag_ids: params.getAll('tag_ids').map(v => Number(v)).filter(n => Number.isFinite(n)),
    search: params.get('kw') || '',
  }
}

function paramsFromFilters(filters) {
  const p = new URLSearchParams()
  for (const k of SINGLE_KEYS) {
    if (filters[k] !== '' && filters[k] != null) p.set(k, filters[k])
  }
  for (const id of filters.topic_ids || []) p.append('topic_ids', id)
  if (filters.exclusive && (filters.topic_ids || []).length > 0) p.set('exclusive', '1')
  for (const id of filters.tag_ids || []) p.append('tag_ids', id)
  if (filters.search) p.set('kw', filters.search)
  return p
}

// The Question Bank. Anyone browses; a signed-in user also gets "+ Add" on the
// cards and a "Generate a paper" panel, closed on every visit. Signed-out
// visitors see the plain bank.
export default function BrowsePage() {
  const { user } = useAuth()
  const canGenerate = !!user

  const [searchParams, setSearchParams] = useSearchParams()
  const filters = useMemo(() => filtersFromParams(searchParams), [searchParams])

  const { items, setItems, total, loading, loadingMore, error, loadMore } =
    useQuestionSearch(filters)
  const [selectedItem, setSelectedItem] = useState(null)

  const selection = useSelection(user?.id ?? null)
  const [panelOpen, setPanelOpen] = useState(false)
  // Mounted on first open, then only hidden, so the panel's form keeps what was
  // typed while it is closed — and nobody who never opens it fetches its config.
  const [panelMounted, setPanelMounted] = useState(false)
  const [selectAllLoading, setSelectAllLoading] = useState(false)
  const [notice, setNotice] = useState(null) // { type: 'warning' | 'success', text }

  const showPanel = canGenerate && panelOpen

  // Escape closes the panel, as it would any drawer — unless a dialog (the
  // settings popup, a question's detail) is on top; Escape is that dialog's.
  useEffect(() => {
    if (!showPanel) return
    const onKey = (e) => {
      if (e.key === 'Escape' && !document.querySelector('[role="dialog"]')) setPanelOpen(false)
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [showPanel])

  function togglePanel() {
    setPanelMounted(true)
    setPanelOpen(open => !open)
  }

  const handleFilterChange = useCallback((patch) => {
    setSearchParams(prev => {
      const current = filtersFromParams(prev)
      const next = { ...current, ...patch }
      if ('topic_ids' in patch && (!patch.topic_ids || patch.topic_ids.length === 0)) {
        next.exclusive = false
      }
      return paramsFromFilters(next)
    }, { replace: true })
  }, [setSearchParams])

  const handleTagsChanged = useCallback((questionId, nextTags) => {
    setItems(prev => prev.map(it => (it.id === questionId ? { ...it, tags: nextTags } : it)))
  }, [setItems])

  // Add up to SELECT_ALL_LIMIT questions matching the current filters to the Selection.
  async function handleSelectAll() {
    setNotice(null)
    setSelectAllLoading(true)
    try {
      const res = await api.questions.list(filtersToListArgs(filters, 1))
      const all = res.items || []
      // Skip premium/locked questions — they can't be generated and the backend
      // would 403 the whole request.
      const matches = all.filter(it => !isLocked(it))
      const skipped = all.length - matches.length
      selection.merge(matches)
      const skippedNote = skipped > 0 ? ` (${skipped} premium skipped)` : ''
      if ((res.total || 0) > SELECT_ALL_LIMIT) {
        setNotice({
          type: 'warning',
          text: `Added the first ${matches.length} questions${skippedNote} — that's the Select All limit.`,
        })
      } else if (matches.length === 0) {
        setNotice({
          type: 'warning',
          text: skipped > 0
            ? `No questions added (${skipped} premium skipped).`
            : 'No questions match the current filters.',
        })
      } else {
        setNotice({ type: 'success', text: `Added ${matches.length} questions${skippedNote}.` })
      }
    } catch (e) {
      setNotice({ type: 'warning', text: e?.message || 'Select All failed.' })
    } finally {
      setSelectAllLoading(false)
    }
  }

  const hasMore = items.length < total
  const count = selection.items.length

  return (
    <div className="max-w-[90%] mx-auto space-y-6">
      <FilterBar filters={filters} onFilterChange={handleFilterChange} />

      <ErrorBanner message={error} />

      <div className={showPanel ? 'lg:grid lg:grid-cols-[1fr_360px] lg:gap-6' : ''}>
        <section className="space-y-6 min-w-0">
          <div className="flex items-center justify-between gap-3">
            <div className="text-sm text-gray-600">
              {loading
                ? 'Loading…'
                : total === 0
                  ? 'No questions match the current filters.'
                  : `Showing ${items.length} of ${total} ${total === 1 ? 'question' : 'questions'}`}
            </div>
            {canGenerate ? (
              <div className="flex items-center gap-2 shrink-0">
                {showPanel ? (
                  <button
                    type="button"
                    onClick={handleSelectAll}
                    disabled={selectAllLoading || loading || total === 0}
                    className="px-3 py-1.5 text-sm border border-blue-600 text-blue-600 rounded hover:bg-blue-50 disabled:opacity-60 disabled:cursor-not-allowed flex items-center gap-2"
                  >
                    {selectAllLoading ? <Spinner size="sm" /> : null}
                    Select All{total > SELECT_ALL_LIMIT ? ` (first ${SELECT_ALL_LIMIT})` : ''}
                  </button>
                ) : null}
                <button
                  type="button"
                  onClick={togglePanel}
                  aria-expanded={panelOpen}
                  aria-controls="generate-panel"
                  className={`px-3 py-1.5 text-sm rounded transition-colors ${
                    panelOpen
                      ? 'bg-blue-50 text-blue-700 border border-blue-600'
                      : 'bg-blue-600 text-white border border-blue-600 hover:bg-blue-700'
                  }`}
                >
                  Generate a paper{count > 0 ? ` (${count})` : ''}
                </button>
              </div>
            ) : null}
          </div>

          {loading ? (
            <div className="flex items-center justify-center py-16"><Spinner size="lg" /></div>
          ) : (
            <div
              className={`grid grid-cols-1 sm:grid-cols-2 gap-4 ${
                showPanel ? 'xl:grid-cols-3' : 'lg:grid-cols-3 xl:grid-cols-4'
              }`}
            >
              {items.map(item => (
                <QuestionCard
                  key={item.id}
                  item={item}
                  onClick={() => setSelectedItem(item)}
                  {...(canGenerate
                    ? {
                        selectable: true,
                        selected: selection.ids.has(item.id),
                        onToggleSelect: () => selection.toggle(item),
                      }
                    : {})}
                />
              ))}
            </div>
          )}

          {!loading && hasMore ? (
            <div className="flex items-center justify-center pt-2 pb-8">
              <button
                type="button"
                onClick={loadMore}
                disabled={loadingMore}
                className="px-6 py-2 bg-blue-600 text-white rounded hover:bg-blue-700 disabled:opacity-60 disabled:cursor-not-allowed flex items-center gap-2"
              >
                {loadingMore ? <Spinner size="sm" /> : null}
                {loadingMore ? 'Loading…' : 'Load more'}
              </button>
            </div>
          ) : null}
        </section>

        {/* Wide screens: a column beside the grid. Narrow screens: a drawer over it,
            with a backdrop that closes it. */}
        {showPanel ? (
          <div
            aria-hidden="true"
            onClick={() => setPanelOpen(false)}
            className="fixed inset-0 z-30 bg-black/30 lg:hidden"
          />
        ) : null}
        {canGenerate && panelMounted ? (
          <aside
            id="generate-panel"
            hidden={!panelOpen}
            className="fixed inset-y-0 right-0 z-40 w-[90%] max-w-sm overflow-y-auto bg-white p-4 shadow-xl space-y-4
              lg:sticky lg:inset-auto lg:top-6 lg:z-auto lg:w-auto lg:max-w-none lg:self-start lg:h-[calc(100vh-3rem)] lg:bg-transparent lg:p-0 lg:pr-1 lg:shadow-none"
          >
            <GeneratePanel
              filters={filters}
              selection={selection}
              notice={notice}
              setNotice={setNotice}
              onClose={() => setPanelOpen(false)}
            />
          </aside>
        ) : null}
      </div>

      {selectedItem ? (
        <QuestionDetailModal
          item={selectedItem}
          onClose={() => setSelectedItem(null)}
          onTagsChanged={handleTagsChanged}
        />
      ) : null}
    </div>
  )
}
