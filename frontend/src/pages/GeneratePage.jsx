import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { api } from '../api/client'
import { useAuth } from '../context/AuthContext'
import FilterBar from '../components/browse/FilterBar'
import QuestionCard from '../components/browse/QuestionCard'
import QuestionDetailModal from '../components/browse/QuestionDetailModal'
import RichTextEditor from '../components/generate/RichTextEditor'
import GenerationSettingsModal from '../components/generate/GenerationSettingsModal'
import InfoTooltip from '../components/InfoTooltip'
import Spinner from '../components/Spinner'
import ErrorBanner from '../components/ErrorBanner'
import { buildPdfFilename } from '../utils/pdfFilename'
import { isLocked, requiredSchoolLevel } from '../utils/premium'
import { filtersToListArgs, useQuestionSearch } from '../hooks/useQuestionSearch'

// Shown when a premium/locked question somehow reaches the cart — /generate/paper
// returns 403 for premium content, so we block before the request and on 403.
const PREMIUM_WARNING = 'Cannot generate: your selection includes premium questions. Remove them or subscribe to unlock.'

// Premium is per school level, so the warning names the groups the selection
// needs — "subscribe to unlock" is useless when there is more than one plan.
function premiumWarningFor(items) {
  const levels = [...new Set(items.map(requiredSchoolLevel).filter(Boolean))]
  if (levels.length === 0) return PREMIUM_WARNING
  return `Cannot generate: your selection includes premium questions. Remove them, or subscribe to ${levels.join(' and ')} premium to unlock.`
}

// The generation presets an admin may override per paper (request field names).
const PRESET_FIELDS = ['cover_body', 'header_text', 'additional_instructions', 'footer_text']
const ALL_PRESETS = Object.fromEntries(PRESET_FIELDS.map(f => [f, true]))
const NO_OVERRIDES = Object.fromEntries(PRESET_FIELDS.map(f => [f, null]))

// One admin preset field: a "Use preset" box, ticked by default; unticked it
// shows the rich-text editor for this paper's override. A new `editorKey`
// remounts the editor, which only takes outside text while it is empty.
function PresetOverride({ label, editorLabel = label, rows, editorKey, usePreset, onToggle, value, onChange }) {
  return (
    <div className="space-y-1">
      <label className="flex items-center gap-2 text-xs text-gray-600 cursor-pointer">
        <input type="checkbox" checked={usePreset} onChange={e => onToggle(e.target.checked)} />
        {label}: use preset
      </label>
      {usePreset ? null : (
        <RichTextEditor key={editorKey} label={editorLabel} rows={rows} value={value} onChange={onChange} />
      )}
    </div>
  )
}

// Max questions the "Select All" button adds in one click.
const SELECT_ALL_LIMIT = 50

const EMPTY_FILTERS = {
  level_id: '',
  stream_id: '',
  subject_id: '',
  school_id: '',
  exam_type_id: '',
  year: '',
  paper_number: '',
  topic_ids: [],
  exclusive: false,
  tag_ids: [],
  search: '',
}

// Trigger a browser download of a Blob under the given filename.
function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  a.remove()
  // Revoke on the next tick so the download has started.
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

// Map the UI filter object to the /generate/select `filters` payload (ints/null).
function filtersToSelectPayload(filters) {
  const num = (v) => (v === '' || v == null ? null : Number(v))
  return {
    subject_id: num(filters.subject_id),
    stream_id: num(filters.stream_id),
    level_id: num(filters.level_id),
    school_id: num(filters.school_id),
    exam_type_id: num(filters.exam_type_id),
    year: num(filters.year),
    paper_number: filters.paper_number || null,
    topic_ids: filters.topic_ids || [],
    exclusive: !!filters.exclusive,
    tag_ids: filters.tag_ids || [],
    search: filters.search || null,
  }
}

// Sentinel value for the admin title dropdown's free-text option.
const CUSTOM_TITLE = '__custom__'

export default function GeneratePage() {
  const { user } = useAuth()
  const isAdmin = user?.role === 'admin'

  const [filters, setFilters] = useState(EMPTY_FILTERS)

  const { items, total, loading, loadingMore, error, loadMore } =
    useQuestionSearch(filters)
  const [selectedItem, setSelectedItem] = useState(null)

  // Selection cart — full list-item objects, de-duped by id.
  const [cart, setCart] = useState([])

  // Autocreate panel state
  const [targetType, setTargetType] = useState('count') // 'marks' | 'count'
  const [targetValue, setTargetValue] = useState('')
  const [autoMode, setAutoMode] = useState('replace') // 'replace' | 'add'
  const [pickingAlgorithm, setPickingAlgorithm] = useState('random') // 'random' | 'in-order'
  const [autoLoading, setAutoLoading] = useState(false)
  const [selectAllLoading, setSelectAllLoading] = useState(false)
  const [notice, setNotice] = useState(null) // { type: 'warning' | 'success', text }

  // PDF generation state
  const [outputMode, setOutputMode] = useState('combined') // 'combined' | 'separate'

  // Cover/header/footer state, driven by the admin-set generation config
  // (GET /api/generation-config). A title still null at generate time ("config
  // not loaded yet") is omitted so the server picks the first configured one.
  // Non-admins only control the title (dropdown of configured titles) and the
  // two subtitles — the server forces the generation presets and always adds a
  // cover.
  // Admins also choose, per preset field, "Use preset" (the default: the field
  // is left out of the request and the server applies the saved preset — see
  // _resolve_generation_options) or an override for this paper. Overrides hold
  // rich-text HTML edited via RichTextEditor; each stays null ("unedited", so it
  // shows and sends the current preset) until the admin types in it, then is
  // kept while the page is open so re-ticking and unticking again brings the
  // edits back. `configVersion` remounts the editors whenever the config
  // changes, so an unedited one shows the new preset.
  // Clearing one leaves "<p></p>", which the renderer treats as blank — so an
  // admin can still choose to print no header.
  const [genConfig, setGenConfig] = useState(null)
  const [settingsOpen, setSettingsOpen] = useState(false) // admin Generation settings popup
  const [includeCover, setIncludeCover] = useState(true) // admin-only toggle
  const [coverTitle, setCoverTitle] = useState(null)
  const [titleMode, setTitleMode] = useState('preset') // 'preset' | 'custom' (admin)
  const [customTitle, setCustomTitle] = useState('')
  const [coverSubtitle1, setCoverSubtitle1] = useState('')
  const [coverSubtitle2, setCoverSubtitle2] = useState('')
  const [usePreset, setUsePreset] = useState(ALL_PRESETS) // admin: { [field]: boolean }
  const [overrides, setOverrides] = useState(NO_OVERRIDES) // admin: { [field]: html | null }
  const [configVersion, setConfigVersion] = useState(0)
  const [generating, setGenerating] = useState(false)
  const [genProgress, setGenProgress] = useState(0)
  const [genError, setGenError] = useState(null)
  const progressTimer = useRef(null)

  const titles = genConfig?.titles ?? []
  // The title that ends up on the cover (and in the PDF filename).
  const effectiveTitle = isAdmin && titleMode === 'custom' ? customTitle : coverTitle

  // Load the generation config for the title list and placeholders. If the
  // fetch fails, the title stays null and the server-side presets apply.
  useEffect(() => {
    const controller = new AbortController()
    api.generationConfig.get(controller.signal)
      .then(cfg => {
        setGenConfig(cfg)
        setConfigVersion(v => v + 1)
        setCoverTitle(prev => prev ?? (cfg.titles[0]?.name ?? ''))
        if (isAdmin && cfg.titles.length === 0) setTitleMode('custom')
      })
      .catch(() => {})
    return () => controller.abort()
  }, [isAdmin])

  function togglePreset(field, checked) {
    setUsePreset(prev => ({ ...prev, [field]: checked }))
  }

  function setOverride(field, value) {
    setOverrides(prev => ({ ...prev, [field]: value }))
  }

  // This paper's text for a preset field: the admin's edits, else the preset.
  const overrideText = field => overrides[field] ?? genConfig?.[field] ?? ''

  // The settings popup saved: adopt the new config. A picked title that was
  // just deleted (or renamed) falls back to the first one; with none left an
  // admin switches to a custom title, as on first load.
  function handleConfigChange(cfg) {
    setGenConfig(cfg)
    setConfigVersion(v => v + 1)
    setCoverTitle(prev => (cfg.titles.some(t => t.name === prev) ? prev : (cfg.titles[0]?.name ?? '')))
    if (cfg.titles.length === 0) setTitleMode('custom')
  }

  const handleFilterChange = useCallback((patch) => {
    setFilters(prev => {
      const next = { ...prev, ...patch }
      if ('topic_ids' in patch && (!patch.topic_ids || patch.topic_ids.length === 0)) {
        next.exclusive = false
      }
      return next
    })
  }, [])

  const cartIds = useMemo(() => new Set(cart.map(it => it.id)), [cart])
  const cartTotalMarks = useMemo(
    () => cart.reduce((sum, it) => sum + (it.marks || 0), 0),
    [cart],
  )
  const hasUnmarked = cart.some(it => it.marks == null)

  function toggleSelect(item) {
    // Belt-and-braces: locked items can't be generated, so never let one into
    // the cart (the per-card Add button is already hidden for these).
    if (isLocked(item)) return
    setCart(prev => (
      prev.some(it => it.id === item.id)
        ? prev.filter(it => it.id !== item.id)
        : [...prev, item]
    ))
  }

  function removeFromCart(id) {
    setCart(prev => prev.filter(it => it.id !== id))
  }

  function mergeIntoCart(newItems) {
    setCart(prev => {
      const seen = new Set(prev.map(it => it.id))
      return [...prev, ...newItems.filter(it => !seen.has(it.id))]
    })
  }

  // Add up to SELECT_ALL_LIMIT questions matching the current filters to the cart.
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
      mergeIntoCart(matches)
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

  async function handleAutocreate() {
    setNotice(null)
    const byMarks = targetType === 'marks'
    const target = Number(targetValue)
    if (!Number.isFinite(target) || target <= 0) {
      setNotice({
        type: 'warning',
        text: byMarks
          ? 'Enter a target mark total greater than 0.'
          : 'Enter a number of questions greater than 0.',
      })
      return
    }

    let requestTarget = target
    let excludeIds = []
    if (autoMode === 'add') {
      requestTarget = byMarks ? target - cartTotalMarks : target - cart.length
      excludeIds = cart.map(it => it.id)
      if (requestTarget <= 0) {
        setNotice({
          type: 'warning',
          text: byMarks
            ? `Your selection already totals ${cartTotalMarks} marks, at or above the target.`
            : `Your selection already has ${cart.length} questions, at or above the target.`,
        })
        return
      }
    }

    setAutoLoading(true)
    try {
      const res = await api.generate.select({
        filters: filtersToSelectPayload(filters),
        target_type: targetType,
        target_value: requestTarget,
        exclude_question_ids: excludeIds,
        algorithm: pickingAlgorithm,
      })
      const newItems = res.items || []
      if (autoMode === 'replace') {
        setCart(newItems)
      } else {
        mergeIntoCart(newItems)
      }
      if (res.warning) {
        setNotice({ type: 'warning', text: res.warning })
      } else if (newItems.length === 0) {
        setNotice({ type: 'warning', text: 'No questions were selected.' })
      } else if (byMarks) {
        const finalTotal = autoMode === 'replace' ? res.total_marks : cartTotalMarks + res.total_marks
        setNotice({ type: 'success', text: `Selected ${newItems.length} questions (${finalTotal} marks).` })
      } else {
        setNotice({ type: 'success', text: `Selected ${newItems.length} questions.` })
      }
    } catch (e) {
      setNotice({ type: 'warning', text: e?.message || 'Autocreate failed.' })
    } finally {
      setAutoLoading(false)
    }
  }

  function stopProgress() {
    if (progressTimer.current) {
      clearInterval(progressTimer.current)
      progressTimer.current = null
    }
  }

  useEffect(() => stopProgress, [])

  async function handleGenerate() {
    if (cart.length === 0 || generating) return
    setNotice(null)
    setGenError(null)
    // Pre-flight: /generate/paper 403s on premium content, so block before the
    // request if a locked item slipped into the cart.
    const lockedInCart = cart.filter(isLocked)
    if (lockedInCart.length > 0) {
      setGenError(premiumWarningFor(lockedInCart))
      return
    }
    setGenerating(true)
    setGenProgress(0)

    // Estimated bar: ease toward ~90% while the server works; completion snaps to 100%.
    stopProgress()
    progressTimer.current = setInterval(() => {
      setGenProgress(p => (p < 90 ? p + Math.max(1, (90 - p) * 0.08) : p))
    }, 200)

    const ids = cart.map(it => it.id)
    // Cover fields shared by every variant (the answer PDF's cover reads "Answers").
    // A title still null (config never loaded) is omitted so the server falls
    // back to the first configured title. Non-admins send only title/subtitles;
    // the server forces the presets for everything else. An admin's ticked
    // "Use preset" fields are omitted too, so the server applies the saved
    // preset; unticked ones send the override (even "", which prints nothing).
    const sendOverride = field => (isAdmin && !usePreset[field] ? { [field]: overrideText(field) } : {})
    const cover = {
      cover_subtitle1: coverSubtitle1,
      cover_subtitle2: coverSubtitle2,
    }
    if (effectiveTitle !== null) cover.cover_title = effectiveTitle
    if (isAdmin) {
      Object.assign(cover, { include_cover: includeCover },
        sendOverride('cover_body'), sendOverride('header_text'), sendOverride('footer_text'))
    }
    // Additional instructions only appear on question pages; the admin's answer
    // request always sends ''.
    const instructions = sendOverride('additional_instructions')
    try {
      if (outputMode === 'combined') {
        const blob = await api.generate.paper({
          question_ids: ids, variant: 'combined', ...instructions, ...cover,
        })
        stopProgress()
        setGenProgress(100)
        downloadBlob(blob, buildPdfFilename({ variant: 'combined', title: effectiveTitle }))
        setNotice({ type: 'success', text: 'Generated combined PDF.' })
      } else {
        const [questionBlob, answerBlob] = await Promise.all([
          api.generate.paper({ question_ids: ids, variant: 'question', ...instructions, ...cover }),
          api.generate.paper({ question_ids: ids, variant: 'answer', ...(isAdmin ? { additional_instructions: '' } : {}), ...cover }),
        ])
        stopProgress()
        setGenProgress(100)
        downloadBlob(questionBlob, buildPdfFilename({ variant: 'question', title: effectiveTitle }))
        // Small gap so the browser doesn't drop the second programmatic download.
        setTimeout(
          () => downloadBlob(answerBlob, buildPdfFilename({ variant: 'answer', title: effectiveTitle })),
          600,
        )
        setNotice({ type: 'success', text: 'Generated question and answer PDFs.' })
      }
    } catch (e) {
      stopProgress()
      // /generate/paper has no admin gate, so a 403 there is always the premium block.
      if (e?.status === 403) {
        setGenError(PREMIUM_WARNING)
      } else {
        setNotice({ type: 'warning', text: e?.message || 'PDF generation failed.' })
      }
    } finally {
      setTimeout(() => { setGenerating(false); setGenProgress(0) }, 800)
    }
  }

  const hasMore = items.length < total

  return (
    <div className="max-w-[90%] mx-auto space-y-6">
        <FilterBar filters={filters} onFilterChange={handleFilterChange} />

        <ErrorBanner message={error} />

        <div className="lg:grid lg:grid-cols-[1fr_360px] lg:gap-6 space-y-6 lg:space-y-0">
          {/* Results */}
          <section className="space-y-4">
            <div className="flex items-center justify-between gap-3">
              <div className="text-sm text-gray-600">
                {loading
                  ? 'Loading…'
                  : total === 0
                    ? 'No questions match the current filters.'
                    : `Showing ${items.length} of ${total} ${total === 1 ? 'question' : 'questions'}`}
              </div>
              <button
                type="button"
                onClick={handleSelectAll}
                disabled={selectAllLoading || loading || total === 0}
                className="px-3 py-1.5 text-sm border border-blue-600 text-blue-600 rounded hover:bg-blue-50 disabled:opacity-60 disabled:cursor-not-allowed flex items-center gap-2 shrink-0"
              >
                {selectAllLoading ? <Spinner size="sm" /> : null}
                Select All{total > SELECT_ALL_LIMIT ? ` (first ${SELECT_ALL_LIMIT})` : ''}
              </button>
            </div>

            {loading ? (
              <div className="flex items-center justify-center py-16"><Spinner size="lg" /></div>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-4">
                {items.map(item => (
                  <QuestionCard
                    key={item.id}
                    item={item}
                    selectable
                    selected={cartIds.has(item.id)}
                    onClick={() => setSelectedItem(item)}
                    onToggleSelect={() => toggleSelect(item)}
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

          {/* Selection cart + autocreate */}
          <aside className="lg:sticky lg:top-6 lg:self-start lg:h-[calc(100vh-3rem)] lg:overflow-y-auto space-y-4 pr-1">
            {/* Autocreate panel */}
            <div className="border border-gray-200 rounded-lg p-4 space-y-3 bg-gray-50">
              <h2 className="text-sm font-semibold text-gray-900">Autocreate Paper</h2>
              <p className="text-xs text-gray-500">
                Auto-pick a set of questions from the current filters, by a target marks total or a
                number of questions.
              </p>
              <div className="flex items-center gap-2">
                <label className="text-xs text-gray-600" htmlFor="target-type">Select by</label>
                <select
                  id="target-type"
                  value={targetType}
                  onChange={e => setTargetType(e.target.value)}
                  className="px-2 py-1 border border-gray-300 rounded text-sm"
                >
                  <option value="count">Number of questions</option>
                  <option value="marks">Marks</option>
                </select>
              </div>
              <div className="flex items-center gap-2">
                <label className="text-xs text-gray-600" htmlFor="target-value">
                  {targetType === 'marks' ? 'Target marks' : 'Number of questions'}
                </label>
                <input
                  id="target-value"
                  type="number"
                  min="1"
                  value={targetValue}
                  onChange={e => setTargetValue(e.target.value)}
                  className="w-24 px-2 py-1 border border-gray-300 rounded text-sm"
                  placeholder={targetType === 'marks' ? 'e.g. 50' : 'e.g. 10'}
                />
              </div>
              <div className="flex gap-3 text-xs text-gray-700">
                <label className="flex items-center gap-1 cursor-pointer">
                  <input
                    type="radio"
                    name="auto-mode"
                    checked={autoMode === 'replace'}
                    onChange={() => setAutoMode('replace')}
                  />
                  Replace selection
                </label>
                <label className="flex items-center gap-1 cursor-pointer">
                  <input
                    type="radio"
                    name="auto-mode"
                    checked={autoMode === 'add'}
                    onChange={() => setAutoMode('add')}
                  />
                  Add to selection
                </label>
              </div>
              <div className="space-y-1">
                <div className="flex items-center gap-1 text-xs font-medium text-gray-700">
                  Picking Algorithm
                  <InfoTooltip label="What does Picking Algorithm do?">
                    <strong>In-order</strong> picks from the top of the filtered list, so the same
                    filters always give the same questions — for a marks target it stops just before
                    exceeding the total; for a question count it takes the first N.{' '}
                    <strong>Random</strong> picks a different set each time — closest it can get to the
                    marks target, or N questions at random.
                  </InfoTooltip>
                </div>
                <div className="flex gap-3 text-xs text-gray-700">
                  <label className="flex items-center gap-1 cursor-pointer">
                    <input
                      type="radio"
                      name="picking-algorithm"
                      checked={pickingAlgorithm === 'in-order'}
                      onChange={() => setPickingAlgorithm('in-order')}
                    />
                    In-order
                  </label>
                  <label className="flex items-center gap-1 cursor-pointer">
                    <input
                      type="radio"
                      name="picking-algorithm"
                      checked={pickingAlgorithm === 'random'}
                      onChange={() => setPickingAlgorithm('random')}
                    />
                    Random
                  </label>
                </div>
              </div>
              <button
                type="button"
                onClick={handleAutocreate}
                disabled={autoLoading}
                className="w-full px-4 py-2 bg-blue-600 text-white rounded text-sm hover:bg-blue-700 disabled:opacity-60 disabled:cursor-not-allowed flex items-center justify-center gap-2"
              >
                {autoLoading ? <Spinner size="sm" /> : null}
                {autoLoading ? 'Selecting…' : 'Autocreate Paper'}
              </button>
              {notice ? (
                <div
                  className={`text-xs rounded px-2 py-1.5 ${
                    notice.type === 'success'
                      ? 'bg-green-50 text-green-700 border border-green-200'
                      : 'bg-amber-50 text-amber-800 border border-amber-200'
                  }`}
                >
                  {notice.text}
                </div>
              ) : null}
            </div>

            {/* Selection cart */}
            <div className="border border-gray-200 rounded-lg p-4 space-y-3">
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-semibold text-gray-900">
                  Selection ({cart.length})
                </h2>
                <div className="flex items-center gap-3">
                  {isAdmin && genConfig ? (
                    <button
                      type="button"
                      onClick={() => setSettingsOpen(true)}
                      className="text-xs text-gray-500 hover:text-blue-600 flex items-center gap-1"
                      title="Generation settings"
                    >
                      <span aria-hidden="true">⚙</span> Settings
                    </button>
                  ) : null}
                  {cart.length > 0 ? (
                    <button
                      type="button"
                      onClick={() => setCart([])}
                      className="text-xs text-gray-500 hover:text-red-600"
                    >
                      Clear
                    </button>
                  ) : null}
                </div>
              </div>

              <div className="text-sm text-gray-700">
                Total: <span className="font-semibold">{cartTotalMarks} marks</span>
                {hasUnmarked ? (
                  <span className="block text-xs text-amber-700 mt-0.5">Some questions have no marks set.</span>
                ) : null}
              </div>

              {cart.length === 0 ? (
                <p className="text-xs text-gray-400">
                  Add questions from the list, or use Autocreate above.
                </p>
              ) : (
                <ul className="space-y-2">
                  {cart.map(it => (
                    <li key={it.id} className="flex items-start justify-between gap-2 text-xs border-b border-gray-100 pb-2">
                      <div className="min-w-0">
                        <div className="font-medium text-gray-800 truncate">
                          {it.paper_info.school_name} {it.paper_info.year} · Q{it.question_number}
                        </div>
                        <div className="text-gray-500">
                          {it.marks != null ? `${it.marks} ${it.marks === 1 ? 'mark' : 'marks'}` : 'No marks'}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => removeFromCart(it.id)}
                        className="text-gray-400 hover:text-red-600 shrink-0"
                        aria-label="Remove"
                      >
                        ✕
                      </button>
                    </li>
                  ))}
                </ul>
              )}

              <div className="space-y-2 pt-1 border-t border-gray-100">
                {isAdmin ? (
                  <label className="flex items-center gap-2 text-xs font-medium text-gray-700 pt-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={includeCover}
                      onChange={e => setIncludeCover(e.target.checked)}
                    />
                    Include cover page
                  </label>
                ) : (
                  // Non-admins always generate with a cover page.
                  <span className="block text-xs font-medium text-gray-700 pt-2">Cover page</span>
                )}
                {(!isAdmin || includeCover) ? (
                  <div className="space-y-2">
                    {isAdmin ? (
                      <>
                        <select
                          aria-label="Title"
                          value={titleMode === 'custom' ? CUSTOM_TITLE : (coverTitle ?? '')}
                          onChange={e => {
                            if (e.target.value === CUSTOM_TITLE) {
                              setTitleMode('custom')
                            } else {
                              setTitleMode('preset')
                              setCoverTitle(e.target.value)
                            }
                          }}
                          className="w-full px-2 py-1 border border-gray-300 rounded text-xs"
                        >
                          {titles.map(t => (
                            <option key={t.id} value={t.name}>{t.name}</option>
                          ))}
                          <option value={CUSTOM_TITLE}>Custom…</option>
                        </select>
                        {titleMode === 'custom' ? (
                          <input
                            type="text"
                            value={customTitle}
                            onChange={e => setCustomTitle(e.target.value)}
                            placeholder="Custom title"
                            className="w-full px-2 py-1 border border-gray-300 rounded text-xs"
                          />
                        ) : null}
                      </>
                    ) : (
                      <select
                        aria-label="Title"
                        value={coverTitle ?? ''}
                        disabled={titles.length === 0}
                        onChange={e => setCoverTitle(e.target.value)}
                        className="w-full px-2 py-1 border border-gray-300 rounded text-xs disabled:bg-gray-100 disabled:text-gray-400"
                      >
                        {titles.map(t => (
                          <option key={t.id} value={t.name}>{t.name}</option>
                        ))}
                      </select>
                    )}
                    <input
                      type="text"
                      value={coverSubtitle1}
                      onChange={e => setCoverSubtitle1(e.target.value)}
                      placeholder={genConfig?.subtitle1_placeholder || 'Subtitle 1'}
                      className="w-full px-2 py-1 border border-gray-300 rounded text-xs"
                    />
                    <input
                      type="text"
                      value={coverSubtitle2}
                      onChange={e => setCoverSubtitle2(e.target.value)}
                      placeholder={genConfig?.subtitle2_placeholder || 'Subtitle 2'}
                      className="w-full px-2 py-1 border border-gray-300 rounded text-xs"
                    />
                    {isAdmin ? (
                      <PresetOverride
                        label="Cover body"
                        editorLabel="Cover letter / message"
                        editorKey={configVersion}
                        usePreset={usePreset.cover_body}
                        onToggle={checked => togglePreset('cover_body', checked)}
                        value={overrideText('cover_body')}
                        onChange={value => setOverride('cover_body', value)}
                      />
                    ) : null}
                    <p className="text-[11px] text-gray-400">
                      Marks box on the cover shows the paper total automatically.
                    </p>
                  </div>
                ) : null}
              </div>

              {isAdmin ? (
                <div className="space-y-2 pt-1">
                  {[
                    ['additional_instructions', 'Additional instructions'],
                    ['header_text', 'Header'],
                    ['footer_text', 'Footer'],
                  ].map(([field, label]) => (
                    <PresetOverride
                      key={field}
                      label={label}
                      rows={2}
                      editorKey={configVersion}
                      usePreset={usePreset[field]}
                      onToggle={checked => togglePreset(field, checked)}
                      value={overrideText(field)}
                      onChange={value => setOverride(field, value)}
                    />
                  ))}
                </div>
              ) : null}

              <div className="space-y-1 pt-1">
                <span className="text-xs text-gray-600">Download as</span>
                <div className="flex flex-col gap-1 text-xs text-gray-700">
                  <label className="flex items-center gap-1 cursor-pointer">
                    <input
                      type="radio"
                      name="output-mode"
                      checked={outputMode === 'combined'}
                      onChange={() => setOutputMode('combined')}
                    />
                    1 combined PDF (answers after questions)
                  </label>
                  <label className="flex items-center gap-1 cursor-pointer">
                    <input
                      type="radio"
                      name="output-mode"
                      checked={outputMode === 'separate'}
                      onChange={() => setOutputMode('separate')}
                    />
                    Separate question &amp; answer PDFs
                  </label>
                </div>
              </div>

              {generating ? (
                <div className="space-y-1">
                  <div className="h-2 w-full bg-gray-200 rounded overflow-hidden">
                    <div
                      className="h-full bg-blue-600 transition-all duration-200"
                      style={{ width: `${Math.round(genProgress)}%` }}
                    />
                  </div>
                  <div className="text-xs text-gray-500">Generating PDFs… {Math.round(genProgress)}%</div>
                </div>
              ) : null}

              {genError ? (
                <div className="text-xs rounded px-2 py-1.5 bg-amber-50 text-amber-800 border border-amber-200">
                  {genError}
                </div>
              ) : null}

              <button
                type="button"
                onClick={handleGenerate}
                disabled={cart.length === 0 || generating}
                className="w-full px-4 py-2 bg-blue-600 text-white rounded text-sm hover:bg-blue-700 disabled:opacity-60 disabled:cursor-not-allowed flex items-center justify-center gap-2"
              >
                {generating ? <Spinner size="sm" /> : null}
                {generating ? 'Generating…' : 'Generate PDF'}
              </button>
            </div>
          </aside>
        </div>

      {isAdmin && genConfig && settingsOpen ? (
        <GenerationSettingsModal
          onClose={() => setSettingsOpen(false)}
          config={genConfig}
          onConfigChange={handleConfigChange}
        />
      ) : null}

      {selectedItem ? (
        <QuestionDetailModal item={selectedItem} onClose={() => setSelectedItem(null)} />
      ) : null}
    </div>
  )
}
