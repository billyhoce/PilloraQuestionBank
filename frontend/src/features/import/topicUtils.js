/** At most one AI labelling call starts per this interval (a paper's questions fan out). */
export const AI_REQUEST_INTERVAL_MS = 1300

/** A queue that starts each `fn` passed to it at least `intervalMs` after the previous one;
 *  resolves with what `fn` resolves to. */
export function createRateLimitedQueue(intervalMs) {
  let lastStart = 0
  return (fn) => {
    const now = Date.now()
    const wait = Math.max(0, lastStart + intervalMs - now)
    lastStart = now + wait
    return new Promise((resolve) => setTimeout(resolve, wait)).then(fn)
  }
}

export function buildTopicLookup(topics) {
  const subtopicById = new Map()
  const topicById = new Map()
  for (const t of topics || []) {
    topicById.set(t.id, { name: t.name, topic_number: t.topic_number })
    for (const s of t.subtopics || []) {
      subtopicById.set(s.id, { name: s.name, topic_name: t.name, topic_number: t.topic_number })
    }
  }
  return { subtopicById, topicById }
}

/** True when a selection's topic or subtopic is not in the loaded list (deleted
 *  elsewhere). False while the list is still loading (`lookup` null). */
export function isSelectionMissing(sel, lookup) {
  if (!lookup) return false
  return sel.subtopic_id != null
    ? !lookup.subtopicById.has(sel.subtopic_id)
    : !lookup.topicById.has(sel.topic_id)
}

export const DELETED_TOPICS_SAVE_ERROR = 'Remove or replace deleted topics before saving'

/** True when any part carries a deleted topic or subtopic; saving would be refused. */
export function partsHaveMissingTopics(parts, lookup) {
  return (parts || []).some((p) => (p.selected || []).some((sel) => isSelectionMissing(sel, lookup)))
}

export function selectionsToAssignments(selections) {
  const byTopicId = new Map()
  for (const sel of selections) {
    if (!byTopicId.has(sel.topic_id)) byTopicId.set(sel.topic_id, [])
    if (sel.subtopic_id != null) byTopicId.get(sel.topic_id).push({ subtopic_id: sel.subtopic_id })
  }
  return [...byTopicId.entries()].map(([topic_id, subtopics]) => ({ topic_id, subtopics }))
}

/** A blank part. Every question has at least one, so this seeds new questions
 *  and questions the AI returned nothing for. */
export function emptyPart() {
  return { label: '', marks: null, selected: [] }
}

/** Normalize parts from any API shape ({label, marks, selections}) into the
 *  editor's working shape. Always returns at least one part. */
export function partsFromApi(parts) {
  const out = (parts || []).map((p) => ({
    label: p.label ?? '',
    marks: p.marks ?? null,
    selected: p.selections || [],
  }))
  return out.length > 0 ? out : [emptyPart()]
}

/** Editor shape -> the `parts` array the save endpoints expect. */
export function partsToPayload(parts) {
  return (parts || []).map((p) => ({
    label: p.label ?? '',
    marks: p.marks ?? null,
    topic_assignments: selectionsToAssignments(p.selected || []),
  }))
}

/** The save endpoints' `parts` (`topic_assignments`, as a topic draft stores them) -> the editor
 *  shape: one selection per subtopic, or the bare topic when it has none. Always at least one part. */
export function partsFromPayload(parts) {
  return partsFromApi((parts || []).map((p) => ({
    label: p.label,
    marks: p.marks,
    selections: (p.topic_assignments || []).flatMap((a) => (a.subtopics?.length
      ? a.subtopics.map((s) => ({ topic_id: a.topic_id, subtopic_id: s.subtopic_id }))
      : [{ topic_id: a.topic_id, subtopic_id: null }])),
  })))
}

/** Sum of the parts' marks, or null when no part carries any — matches the
 *  backend's SUM semantics so the editor total agrees with what gets saved. */
export function partsTotalMarks(parts) {
  const marked = (parts || []).filter((p) => p.marks != null)
  if (marked.length === 0) return null
  return marked.reduce((sum, p) => sum + Number(p.marks), 0)
}
