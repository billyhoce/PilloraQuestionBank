import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { api } from '../../api/client'
import ErrorBanner from '../../components/ErrorBanner'
import PartsEditor from '../../components/PartsEditor'
import Spinner from '../../components/Spinner'
import useTopicList from '../../hooks/useTopicList'
import { AUTOSAVE_DELAY_MS, SAVE_LABEL } from './autosave'
import RectPreview from './RectPreview'
import {
  AI_REQUEST_INTERVAL_MS, DELETED_TOPICS_SAVE_ERROR, createRateLimitedQueue, partsFromPayload,
  partsHaveMissingTopics, partsToPayload,
} from './topicUtils'

// Each question's parts autosave to the paper's topic draft on the server, one debounced save per
// question: { saveState, saveError, schedule(number, parts), saveNow(number, parts), flush() ->
// whether everything saved }. A save still waiting when the step closes is sent then.
function useDraftAutosave(jobId, paperKey) {
  const timers = useRef({})
  const latest = useRef({})
  const inFlight = useRef(new Set())
  const failed = useRef(new Set())
  const [saveState, setSaveState] = useState('idle')
  const [saveError, setSaveError] = useState(null)

  const save = useCallback((number) => {
    const settle = () => {
      const busy = Object.keys(timers.current).length > 0 || inFlight.current.size > 0
      setSaveState(failed.current.size ? 'error' : busy ? 'saving' : 'saved')
    }
    clearTimeout(timers.current[number])
    delete timers.current[number]
    // Settles (never rejects) once the save is done; flush waits on it.
    const done = api.import.saveTopicDraft(jobId, paperKey, number, latest.current[number])
      .then(() => {
        failed.current.delete(number)
        if (!failed.current.size) setSaveError(null)
      }, (e) => {
        failed.current.add(number)
        setSaveError(e.message || 'The topics could not be saved')
      })
      .finally(() => {
        inFlight.current.delete(done)
        settle()
      })
    inFlight.current.add(done)
    return done
  }, [jobId, paperKey])

  const schedule = (number, parts) => {
    latest.current[number] = parts
    clearTimeout(timers.current[number])
    timers.current[number] = setTimeout(() => save(number), AUTOSAVE_DELAY_MS)
    setSaveState('saving')
  }

  const saveNow = (number, parts) => {
    latest.current[number] = parts
    setSaveState('saving')
    return save(number)
  }

  const flush = async () => {
    await Promise.all([...Object.keys(timers.current).map(n => save(Number(n))), ...inFlight.current])
    return failed.current.size === 0
  }

  useEffect(() => () => {
    Object.keys(timers.current).forEach(n => save(Number(n)))
  }, [save])

  return { saveState, saveError, schedule, saveNow, flush }
}

// AI labelling of the paper's questions, one call per question through the rate-limited queue.
// On mount it labels every question with no draft entry; `label(number, { rerun: true })` (Re-run
// AI / Retry) labels one again. The server keeps each suggestion in the draft itself, so one that
// lands after the step closed is not lost. A result is applied through `onSuggestion(number,
// result)` when the server kept it, or when it was not kept only because the entry is the admin's
// and the admin asked for it (a Re-run). Any other result is dropped: the question was edited after
// its call started (the admin's edit wins), or it is `stale` (its boxes or the paper's subject or
// stream changed meanwhile), in which case a question still without an entry is labelled once more.
// Returns { labels, label, noteEdit, anyLabelling }; `labels[number]` is { status: 'labelling' |
// 'suggested' | 'error' | null, error }.
function useAiLabelling(jobId, paperKey, questions, draft, onSuggestion) {
  const [labels, setLabels] = useState(() => Object.fromEntries(questions.map((q) => {
    const entry = draft?.[q.number]
    return [q.number, { status: entry ? (entry.source === 'ai' ? 'suggested' : null) : 'labelling', error: null }]
  })))
  const enqueue = useMemo(() => createRateLimitedQueue(AI_REQUEST_INTERVAL_MS), [])
  const controller = useRef(null)
  const edits = useRef({})
  // Whether each question has a draft entry (from the draft, an edit or an applied suggestion).
  const hasEntry = useRef(Object.fromEntries(questions.map(q => [q.number, Boolean(draft?.[q.number])])))
  const apply = useRef(onSuggestion)
  useEffect(() => { apply.current = onSuggestion })

  const label = useCallback(async function run(number, { rerun = false, again = false } = {}) {
    const set = (state) => setLabels((l) => ({ ...l, [number]: state }))
    const signal = controller.current?.signal
    set({ status: 'labelling', error: null })
    const editsBefore = edits.current[number] ?? 0
    try {
      const result = await enqueue(() => {
        if (signal?.aborted) throw new DOMException('The step was closed', 'AbortError')
        return api.import.labelTopicDraftQuestion(jobId, paperKey, number, signal)
      })
      const edited = (edits.current[number] ?? 0) !== editsBefore
      const applied = !edited && (result.saved || (rerun && result.reason === 'admin'))
      if (applied) {
        hasEntry.current[number] = true
        apply.current(number, result)
      } else if (!edited && result.reason === 'stale' && !hasEntry.current[number]) {
        if (!again) return run(number, { again: true })
        set({ status: 'error', error: 'The question changed while it was labelled' })
        return undefined
      }
      set({ status: applied ? 'suggested' : null, error: null })
    } catch (e) {
      if (e?.name === 'AbortError') return undefined
      set({ status: 'error', error: e?.message || 'Labeling failed' })
    }
    return undefined
  }, [enqueue, jobId, paperKey])

  useEffect(() => {
    const c = new AbortController()
    controller.current = c
    questions.filter((q) => !draft?.[q.number]).forEach((q) => { label(q.number) })
    return () => c.abort()
    // Only the questions without a draft when the step opened.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const noteEdit = (number) => {
    edits.current[number] = (edits.current[number] ?? 0) + 1
    hasEntry.current[number] = true
  }
  const anyLabelling = Object.values(labels).some((l) => l.status === 'labelling')
  return { labels, label, noteEdit, anyLabelling }
}

// Per question: how its labelling went, and Re-run AI / Retry.
function LabelStatus({ state, onLabel }) {
  const { status, error } = state ?? {}
  return (
    <div className="flex items-center gap-2">
      {status === 'labelling' && (
        <span className="flex items-center gap-1 text-xs text-gray-500"><Spinner size="sm" /> Labeling…</span>
      )}
      {status === 'suggested' && <span className="text-xs text-green-700">Suggested</span>}
      {status === 'error' && <span className="text-xs text-red-600">{error}</span>}
      <button
        type="button" onClick={onLabel} disabled={status === 'labelling'}
        className="text-xs px-2 py-1 rounded border border-gray-300 hover:border-blue-400 disabled:opacity-50"
      >
        {status === 'error' ? 'Retry' : 'Re-run AI'}
      </button>
    </div>
  )
}

// The question rectangles of `question`, cropped from the review page images.
function QuestionImages({ paper, question }) {
  if (!question.question_rects.length) return <p className="text-xs text-gray-500">No question images</p>
  return question.question_rects.map((rect, i) => {
    const page = paper.pages.find(p => p.page === rect.page)
    return page?.url
      ? <RectPreview key={i} url={page.url} page={page} rect={rect} alt={`Question ${question.number}, box ${i + 1}`} />
      : <p key={i} className="text-xs text-gray-500">Page {rect.page} has no image.</p>
  })
}

/**
 * Auto import's topic step: the last step of reviewing a question paper, before Confirm. Each
 * question's question images beside a Parts editor, started from the paper's topic draft (`draft`:
 * { [question number]: { parts, source } }, blank parts for a question without one). A question
 * without an entry is labelled by the AI on mount; Re-run AI / Retry labels one again. Every edit
 * is saved to the draft (debounced, per question); edits and applied suggestions are reported
 * through `onDraftChange(number, parts, source)`. Confirm saves whatever is still waiting, then
 * calls `onConfirm`; it waits while any question is labelling or a chip names a deleted topic.
 * Confirm without finishing topics asks first, then does the same without waiting for labelling.
 */
export default function TopicStep({
  jobId, paper, draft, subjectId, streamId, header, confirmLabel, canConfirm = true,
  confirming, error, onConfirm, onDraftChange,
}) {
  const topicList = useTopicList(subjectId, streamId)
  const [parts, setParts] = useState(() => Object.fromEntries(
    paper.questions.map(q => [q.number, partsFromPayload(draft?.[q.number]?.parts)]),
  ))
  const autosave = useDraftAutosave(jobId, paper.key)
  const [flushing, setFlushing] = useState(false)
  // A suggestion the server kept is the question's draft already; one it did not keep (the entry
  // was the admin's: Re-run AI) is saved at once, as the admin's.
  const ai = useAiLabelling(jobId, paper.key, paper.questions, draft, (number, result) => {
    setParts(p => ({ ...p, [number]: partsFromPayload(result.parts) }))
    if (!result.saved) autosave.saveNow(number, result.parts)
    onDraftChange?.(number, result.parts, result.saved ? 'ai' : 'admin')
  })

  function edit(number, next) {
    ai.noteEdit(number)
    setParts(p => ({ ...p, [number]: next }))
    const payload = partsToPayload(next)
    autosave.schedule(number, payload)
    onDraftChange?.(number, payload)
  }

  const anyDeleted = Object.values(parts).some(p => partsHaveMissingTopics(p, topicList.lookup))
  const busy = confirming || flushing

  async function confirm() {
    setFlushing(true)
    const saved = await autosave.flush()
    setFlushing(false)
    if (saved) await onConfirm()
  }

  // The deliberate way past unfinished topics (the AI is down, the subject has no topic list yet):
  // the draft as it stands, even mid-labelling; the confirm gives a question without an entry one
  // blank part.
  function confirmWithoutFinishing() {
    if (!window.confirm('Confirm this paper without finishing its topics? Questions still labelling or without topics get one blank part; set them later in Manage Papers.')) return
    confirm()
  }

  return (
    <div className="p-4 max-w-[90%] mx-auto">
      <div className="flex items-start justify-between gap-4 mb-4">
        <div className="flex flex-col gap-1">
          {header}
          <h1 className="text-lg font-semibold text-gray-900">Topics</h1>
          <p className="text-xs text-gray-500">The parts, topics and marks of each question. Saved as you go; the paper is imported when you confirm.</p>
        </div>
        <span
          role="status" aria-label="Topic draft" data-state={autosave.saveState}
          className={`text-xs ${autosave.saveState === 'error' ? 'text-red-600' : 'text-gray-500'}`}
        >
          {SAVE_LABEL[autosave.saveState] ?? ''}
        </span>
      </div>
      {autosave.saveError && <ErrorBanner message={autosave.saveError} />}
      {topicList.error && !topicList.topics && <ErrorBanner message={topicList.error} />}

      <div className="space-y-6">
        {paper.questions.map(q => (
          <section key={q.number} aria-label={`Question ${q.number}`} className="border border-gray-200 rounded-lg p-4 bg-white">
            <div className="flex items-center justify-between mb-3">
              <h2 className="font-semibold text-gray-900">Q{q.number}</h2>
              <LabelStatus state={ai.labels[q.number]} onLabel={() => ai.label(q.number, { rerun: true })} />
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div className="flex flex-col gap-2 max-h-screen overflow-y-auto bg-gray-50 rounded p-2">
                <QuestionImages paper={paper} question={q} />
              </div>
              <PartsEditor parts={parts[q.number]} topicList={topicList} onChange={next => edit(q.number, next)} />
            </div>
          </section>
        ))}
      </div>

      <div className="mt-6 flex items-center justify-end gap-3 sticky bottom-0 bg-white py-3 border-t border-gray-200">
        {error && <div className="mr-auto"><ErrorBanner message={error} /></div>}
        {anyDeleted && <p className="text-xs text-red-600">{DELETED_TOPICS_SAVE_ERROR}</p>}
        <button
          type="button" onClick={confirmWithoutFinishing} disabled={busy || anyDeleted || !canConfirm}
          className="text-sm text-gray-600 hover:text-gray-800 hover:underline disabled:opacity-50 disabled:no-underline"
        >
          Confirm without finishing topics
        </button>
        <button
          type="button" onClick={confirm} disabled={busy || anyDeleted || ai.anyLabelling || !canConfirm}
          className="bg-blue-600 hover:bg-blue-700 text-white rounded px-6 py-2 text-sm font-medium flex items-center gap-2 disabled:opacity-50"
        >
          {busy && <Spinner size="sm" />}
          {confirmLabel}
        </button>
      </div>
    </div>
  )
}
