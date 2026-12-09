import { useCallback, useEffect, useMemo, useState } from 'react'
import { isLocked } from '../utils/premium'

// The Selection: questions a signed-in user has picked for their next paper.
// Kept in sessionStorage so it lasts for the browser tab's session (leaving the
// Question Bank, reloads), tagged with its owner so it never leaks to another
// account; logout clears it outright (clearStoredSelection).
const STORAGE_KEY = 'pqb.selection'

function load(userId) {
  try {
    const stored = JSON.parse(sessionStorage.getItem(STORAGE_KEY))
    if (stored?.userId === userId && Array.isArray(stored.items)) return stored.items
  } catch { /* unreadable storage: start empty */ }
  return []
}

export function clearStoredSelection() {
  try { sessionStorage.removeItem(STORAGE_KEY) } catch { /* storage unavailable */ }
}

export function useSelection(userId) {
  const [items, setItems] = useState(() => load(userId))
  // A different user (sign-in, account switch) gets their own stored Selection.
  const [owner, setOwner] = useState(userId)
  if (owner !== userId) {
    setOwner(userId)
    setItems(load(userId))
  }

  useEffect(() => {
    // Signed out there is no Selection; leave the stored one for its owner.
    if (userId == null) return
    try {
      sessionStorage.setItem(STORAGE_KEY, JSON.stringify({ userId, items }))
    } catch { /* storage full or unavailable: the Selection still works in memory */ }
  }, [userId, items])

  const ids = useMemo(() => new Set(items.map(it => it.id)), [items])

  // Belt-and-braces: a locked question can't be generated, so never let one in
  // by hand (its card shows a subscribe link instead of + Add anyway).
  const toggle = useCallback((item) => {
    if (isLocked(item)) return
    setItems(prev => (
      prev.some(it => it.id === item.id)
        ? prev.filter(it => it.id !== item.id)
        : [...prev, item]
    ))
  }, [])

  const merge = useCallback((newItems) => {
    setItems(prev => {
      const seen = new Set(prev.map(it => it.id))
      return [...prev, ...newItems.filter(it => !seen.has(it.id))]
    })
  }, [])

  const remove = useCallback((id) => setItems(prev => prev.filter(it => it.id !== id)), [])
  const replace = useCallback((newItems) => setItems(newItems), [])
  const clear = useCallback(() => setItems([]), [])

  return { items, ids, toggle, merge, remove, replace, clear }
}
