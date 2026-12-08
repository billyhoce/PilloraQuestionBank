import { useCallback, useEffect, useRef, useState } from 'react'
import { api } from '../../api/client'
import ErrorBanner from '../../components/ErrorBanner'
import PartsEditor from '../../components/PartsEditor'
import Spinner from '../../components/Spinner'
import useTopicList from '../../hooks/useTopicList'
import RectPreview from './RectPreview'
import { DELETED_TOPICS_SAVE_ERROR, partsFromPayload, partsHaveMissingTopics, partsToPayload } from './topicUtils'

export const DRAFT_SAVE_DELAY_MS = 800

const SAVE_LABEL = { saving: 'Saving…', saved: 'Saved', error: 'Not saved' }

// Each question's parts autosave to the paper's topic draft on the server, one debounced save per
// question: { saveState, saveError, schedule(number, parts), flush() -> whether everything saved }.
// A save still waiting when the step closes is sent then.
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
    timers.current[number] = setTimeout(() => save(number), DRAFT_SAVE_DELAY_MS)
    setSaveState('saving')
  }

  const flush = async () => {
    await Promise.all([...Object.keys(timers.current).map(n => save(Number(n))), ...inFlight.current])
    return failed.current.size === 0
  }

  useEffect(() => () => {
    Object.keys(timers.current).forEach(n => save(Number(n)))
  }, [save])

  return { saveState, saveError, schedule, flush }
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
 * { [question number]: { parts } }, blank parts for a question without one). Every edit is saved
 * to the draft (debounced, per question) and reported through `onDraftChange(number, parts)`.
 * Confirm saves whatever is still waiting, then calls `onConfirm`; it waits while a chip names a
 * deleted topic.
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

  function edit(number, next) {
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
            <h2 className="font-semibold text-gray-900 mb-3">Q{q.number}</h2>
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
          type="button" onClick={confirm} disabled={busy || anyDeleted || !canConfirm}
          className="bg-blue-600 hover:bg-blue-700 text-white rounded px-6 py-2 text-sm font-medium flex items-center gap-2 disabled:opacity-50"
        >
          {busy && <Spinner size="sm" />}
          {confirmLabel}
        </button>
      </div>
    </div>
  )
}
