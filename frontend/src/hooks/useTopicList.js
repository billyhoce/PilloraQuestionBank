import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { api } from '../api/client'
import { buildTopicLookup } from '../features/import/topicUtils'

// The list with a just-created topic or subtopic merged in, so its chip resolves
// even if the refetch that follows fails or is overtaken.
function withCreated(topics, draft, created) {
  if (draft.kind === 'subtopic') {
    return topics.map((t) => (t.id === draft.topic_id
      ? { ...t, subtopics: [...(t.subtopics || []), { id: created.id, name: draft.name }] }
      : t))
  }
  return [...topics, { id: created.id, name: draft.name, topic_number: draft.topic_number, subtopics: [] }]
    .sort((a, b) => a.topic_number - b.topic_number)
}

/**
 * The topic list of one (subject, stream), as every topic picker on a page sees it.
 *
 * - `refresh()` refetches (pickers call it when they open, so topics added in another
 *   tab show up); a refresh already in flight is reused, and the old list stays until
 *   the new one arrives. A failed refresh keeps the old list.
 * - `create(draft)` adds a topic (`{kind: 'topic', name, topic_number}`) or subtopic
 *   (`{kind: 'subtopic', topic_id, name}`), refetches, and resolves to the new
 *   `{topic_id, subtopic_id}` selection. It rejects with the server's message.
 * - `topics`/`lookup` are null until the first load for the current (subject, stream).
 */
export default function useTopicList(subjectId, streamId) {
  const key = subjectId != null && streamId != null ? `${subjectId}:${streamId}` : null
  // Results are stored with the key they were fetched for, so a list for the
  // previous (subject, stream) never shows as the current one.
  const [loaded, setLoaded] = useState({ key: null, topics: null, error: null })
  const inFlight = useRef(null)
  const latestSeq = useRef(0)

  const load = useCallback((force = false) => {
    if (!key) return Promise.resolve()
    if (!force && inFlight.current?.key === key) return inFlight.current.promise
    const seq = ++latestSeq.current
    const promise = api.topics.list(subjectId, streamId)
      .then(
        (topics) => { if (seq === latestSeq.current) setLoaded({ key, topics, error: null }) },
        (e) => {
          if (seq !== latestSeq.current) return
          setLoaded((prev) => (prev.key === key && prev.topics
            ? prev
            : { key, topics: null, error: e.message || 'Failed to load topics' }))
        },
      )
      .finally(() => { if (inFlight.current?.promise === promise) inFlight.current = null })
    inFlight.current = { key, promise }
    return promise
  }, [key, subjectId, streamId])

  useEffect(() => { load() }, [load])

  const current = loaded.key === key ? loaded : { topics: null, error: null }
  const topics = current.topics
  const lookup = useMemo(() => (topics ? buildTopicLookup(topics) : null), [topics])
  const refresh = useCallback(() => load(), [load])

  const create = useCallback(async (draft) => {
    const created = draft.kind === 'subtopic'
      ? await api.subtopics.create({ topic_id: draft.topic_id, name: draft.name })
      : await api.topics.create({
        subject_id: subjectId, stream_id: streamId, name: draft.name, topic_number: draft.topic_number,
      })
    setLoaded((prev) => (prev.key === key && prev.topics
      ? { ...prev, topics: withCreated(prev.topics, draft, created) }
      : prev))
    // Forced: a refresh already in flight may have started before the create.
    await load(true)
    return draft.kind === 'subtopic'
      ? { topic_id: draft.topic_id, subtopic_id: created.id }
      : { topic_id: created.id, subtopic_id: null }
  }, [load, key, subjectId, streamId])

  return { topics, lookup, error: current.error, refresh, create }
}
