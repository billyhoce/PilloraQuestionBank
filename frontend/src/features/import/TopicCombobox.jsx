import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { formatTopic } from '../../utils/topicFormat'

// Every topic is pickable on its own (a bare topic label), followed by its subtopics.
function flattenTopics(topics) {
  const out = []
  for (const t of topics) {
    const base = { topic_id: t.id, topic_name: t.name, topic_number: t.topic_number }
    out.push({ ...base, key: `t-${t.id}`, subtopic_id: null, subtopic_name: null })
    for (const s of t.subtopics || []) {
      out.push({ ...base, key: `s-${s.id}`, subtopic_id: s.id, subtopic_name: s.name })
    }
  }
  return out
}

function nextTopicNumber(topics) {
  return topics.reduce((max, t) => Math.max(max, t.topic_number), 0) + 1
}

/**
 * Inline form for a new topic or subtopic. `onCreate(draft)` resolves to the new
 * selection, or rejects with a message to show.
 */
function CreateTopicForm({ topics, initialName, onCreate, onCancel }) {
  const radioName = useId()
  // Untouched fields follow the list, which a refresh may change while the form is open.
  const [chosenKind, setKind] = useState(null)
  const kind = chosenKind ?? (topics.length > 0 ? 'subtopic' : 'topic')
  const [name, setName] = useState(initialName)
  const [typedNumber, setNumber] = useState(null)
  const number = typedNumber ?? String(nextTopicNumber(topics))
  const [parentId, setParentId] = useState('')
  const [error, setError] = useState(null)
  const [busy, setBusy] = useState(false)

  async function submit() {
    if (busy) return
    const trimmed = name.trim()
    if (!trimmed) return setError('Enter a name')
    let draft
    if (kind === 'topic') {
      const n = Number(number)
      if (!Number.isInteger(n) || n < 1) return setError('Number must be a whole number of at least 1')
      draft = { kind, name: trimmed, topic_number: n }
    } else {
      if (!parentId) return setError('Choose the topic it goes under')
      draft = { kind, topic_id: Number(parentId), name: trimmed }
    }
    setBusy(true)
    setError(null)
    try {
      await onCreate(draft)
    } catch (e) {
      setError(e.message || 'Could not create it')
      setBusy(false)
    }
  }

  function onKeyDown(e) {
    // Enter submits from the text fields only; on a button or select it keeps its own meaning.
    if (e.key === 'Enter' && e.target.tagName === 'INPUT' && e.target.type !== 'radio') {
      e.preventDefault()
      submit()
    }
    if (e.key === 'Escape') onCancel()
  }

  const inputClass = 'flex-1 border border-gray-300 rounded px-2 py-1 text-sm focus:outline-none focus:border-blue-400'
  return (
    <div
      role="group"
      aria-label="New topic or subtopic"
      onKeyDown={onKeyDown}
      className="absolute z-20 left-0 right-0 mt-1 bg-white border border-gray-200 rounded shadow-md p-3 text-sm flex flex-col gap-2"
    >
      <div className="flex items-center gap-3 text-gray-700">
        <span className="text-xs uppercase tracking-wide text-gray-500">New</span>
        <label className="flex items-center gap-1">
          <input type="radio" name={radioName} checked={kind === 'topic'} onChange={() => setKind('topic')} />
          Topic
        </label>
        <label className="flex items-center gap-1">
          <input
            type="radio"
            name={radioName}
            checked={kind === 'subtopic'}
            onChange={() => setKind('subtopic')}
            disabled={topics.length === 0}
          />
          Subtopic
        </label>
      </div>
      <label className="flex items-center gap-2 text-gray-600">
        <span className="w-14">Name</span>
        <input autoFocus type="text" value={name} onChange={(e) => setName(e.target.value)} className={inputClass} />
      </label>
      {kind === 'topic' ? (
        <label className="flex items-center gap-2 text-gray-600">
          <span className="w-14">Number</span>
          <input type="number" min="1" value={number} onChange={(e) => setNumber(e.target.value)} className={inputClass} />
        </label>
      ) : (
        <label className="flex items-center gap-2 text-gray-600">
          <span className="w-14">Under</span>
          <select value={parentId} onChange={(e) => setParentId(e.target.value)} className={inputClass}>
            <option value="">Choose a topic…</option>
            {topics.map((t) => (
              <option key={t.id} value={t.id}>{formatTopic(t.topic_number, t.name)}</option>
            ))}
          </select>
        </label>
      )}
      {error && <p className="text-xs text-red-600">{error}</p>}
      <div className="flex justify-end gap-2">
        <button
          type="button"
          onClick={onCancel}
          className="text-xs px-3 py-1 rounded border border-gray-300 text-gray-700 hover:bg-gray-50"
        >Cancel</button>
        <button
          type="button"
          onClick={submit}
          disabled={busy}
          className="text-xs px-3 py-1 rounded bg-blue-600 hover:bg-blue-700 text-white disabled:opacity-50"
        >Create</button>
      </div>
    </div>
  )
}

/**
 * Searchable picker over a (subject, stream)'s topics and subtopics.
 * - `onOpen` fires each time the dropdown opens, so the owner can refetch the list.
 * - With `onCreate`, typed text offers a "+ Create" row that opens CreateTopicForm;
 *   the created topic or subtopic is then added through `onAdd`.
 */
export default function TopicCombobox({ topics, selected, onAdd, onOpen, onCreate, placeholder = 'Add topic…' }) {
  const [query, setQuery] = useState('')
  const [open, setOpen] = useState(false)
  const [activeIdx, setActiveIdx] = useState(0)
  const [createName, setCreateName] = useState(null)
  const containerRef = useRef(null)
  const inputRef = useRef(null)
  // A create resolves after a network round trip; add through the latest onAdd so
  // edits made meanwhile aren't overwritten by a stale parts array.
  const onAddRef = useRef(onAdd)
  useEffect(() => { onAddRef.current = onAdd })

  const flat = useMemo(() => flattenTopics(topics || []), [topics])
  const selectedKeys = useMemo(
    () => new Set((selected || []).map(s => `${s.topic_id}-${s.subtopic_id}`)),
    [selected]
  )

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    return flat
      .filter(opt => !selectedKeys.has(`${opt.topic_id}-${opt.subtopic_id}`))
      .filter(opt => {
        if (!q) return true
        const label = opt.subtopic_name ? `${opt.topic_name} ${opt.subtopic_name}` : opt.topic_name
        return label.toLowerCase().includes(q)
      })
      .slice(0, 50)
  }, [flat, query, selectedKeys])

  // Shown whenever something is typed, even if it matches: a subtopic name may
  // legitimately repeat under another topic. The server refuses true duplicates.
  const canCreate = !!onCreate && topics != null && query.trim() !== ''
  const rowCount = filtered.length + (canCreate ? 1 : 0)

  useEffect(() => { setActiveIdx(0) }, [query, open])

  useEffect(() => {
    function onDocClick(e) {
      if (containerRef.current && !containerRef.current.contains(e.target)) {
        setOpen(false)
        setCreateName(null)
      }
    }
    document.addEventListener('mousedown', onDocClick)
    return () => document.removeEventListener('mousedown', onDocClick)
  }, [])

  function openList() {
    if (open) return
    setOpen(true)
    onOpen?.()
  }

  function pick(opt) {
    onAdd({ topic_id: opt.topic_id, subtopic_id: opt.subtopic_id })
    setQuery('')
    setOpen(false)
    inputRef.current?.focus()
  }

  function startCreate() {
    setCreateName(query.trim())
    setOpen(false)
  }

  async function create(draft) {
    const selection = await onCreate(draft)
    onAddRef.current(selection)
    setCreateName(null)
    setQuery('')
  }

  function onKeyDown(e) {
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      openList()
      setActiveIdx(i => Math.min(i + 1, rowCount - 1))
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      setActiveIdx(i => Math.max(i - 1, 0))
    } else if (e.key === 'Enter') {
      e.preventDefault()
      if (filtered[activeIdx]) pick(filtered[activeIdx])
      else if (canCreate && activeIdx === filtered.length) startCreate()
    } else if (e.key === 'Escape') {
      setOpen(false)
    }
  }

  return (
    <div ref={containerRef} className="relative w-full max-w-sm">
      <input
        ref={inputRef}
        type="text"
        value={query}
        onChange={(e) => { setQuery(e.target.value); openList() }}
        onFocus={openList}
        onKeyDown={onKeyDown}
        placeholder={placeholder}
        className="w-full border border-gray-300 rounded px-2 py-1 text-sm focus:outline-none focus:border-blue-400"
      />
      {open && rowCount > 0 && (
        <ul className="absolute z-10 left-0 right-0 mt-1 bg-white border border-gray-200 rounded shadow-md max-h-60 overflow-auto text-sm">
          {filtered.map((opt, i) => (
            <li
              key={opt.key}
              onMouseDown={(e) => { e.preventDefault(); pick(opt) }}
              onMouseEnter={() => setActiveIdx(i)}
              className={`px-2 py-1 cursor-pointer ${i === activeIdx ? 'bg-blue-50' : ''}`}
            >
              <span className="text-gray-900">{formatTopic(opt.topic_number, opt.topic_name)}</span>
              {opt.subtopic_name && <span className="text-gray-500"> &raquo; {opt.subtopic_name}</span>}
            </li>
          ))}
          {canCreate && (
            <li
              onMouseDown={(e) => { e.preventDefault(); startCreate() }}
              onMouseEnter={() => setActiveIdx(filtered.length)}
              className={`px-2 py-1 cursor-pointer text-blue-700 border-t border-gray-100 ${activeIdx === filtered.length ? 'bg-blue-50' : ''}`}
            >
              + Create "{query.trim()}"…
            </li>
          )}
        </ul>
      )}
      {createName != null && (
        <CreateTopicForm
          topics={topics || []}
          initialName={createName}
          onCreate={create}
          onCancel={() => setCreateName(null)}
        />
      )}
      {open && rowCount === 0 && query.trim() && (
        <div className="absolute z-10 left-0 right-0 mt-1 bg-white border border-gray-200 rounded shadow-md px-2 py-1 text-sm text-gray-500">
          No matches
        </div>
      )}
    </div>
  )
}
