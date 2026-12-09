import { createContext, useContext, useEffect, useState } from 'react'
import { api, setUnauthorizedHandler } from '../api/client'
import { clearStoredSelection } from '../hooks/useSelection'

const AuthContext = createContext(null)

export function AuthProvider({ children }) {
  const [user, setUser] = useState(null)
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    setUnauthorizedHandler(() => {
      setUser(null)
    })

    api.auth.me()
      .then(setUser)
      .catch(() => setUser(null))
      .finally(() => setLoading(false))
  }, [])

  async function login(email, password) {
    await api.auth.login(email, password)
    const me = await api.auth.me()
    setUser(me)
    return me
  }

  async function logout() {
    await api.auth.logout()
    // Logging out ends the Selection; an expired session (401) keeps it for
    // the same user signing back in.
    clearStoredSelection()
    setUser(null)
  }

  return (
    <AuthContext.Provider value={{ user, loading, login, logout }}>
      {children}
    </AuthContext.Provider>
  )
}

export function useAuth() {
  return useContext(AuthContext)
}
