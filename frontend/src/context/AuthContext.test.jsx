import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { AuthProvider, useAuth } from './AuthContext'
import { api } from '../api/client'

vi.mock('../api/client', () => ({
  api: { auth: { me: vi.fn(), login: vi.fn(), logout: vi.fn() } },
  setUnauthorizedHandler: vi.fn(),
}))

function Probe() {
  const { user, logout } = useAuth()
  return (
    <>
      <span>{user ? `signed in as ${user.id}` : 'signed out'}</span>
      <button type="button" onClick={() => logout().catch(() => {})}>Log out</button>
    </>
  )
}

async function renderSignedIn() {
  api.auth.me.mockResolvedValue({ id: 1, role: 'public' })
  render(<AuthProvider><Probe /></AuthProvider>)
  await screen.findByText('signed in as 1')
}

beforeEach(() => {
  vi.clearAllMocks()
  sessionStorage.clear()
  sessionStorage.setItem('pqb.selection', JSON.stringify({ userId: 1, items: [{ id: 5 }] }))
})

describe('logout', () => {
  it('ends the Selection', async () => {
    await renderSignedIn()
    api.auth.logout.mockResolvedValue(null)
    await userEvent.click(screen.getByRole('button', { name: 'Log out' }))
    expect(await screen.findByText('signed out')).toBeInTheDocument()
    expect(sessionStorage.getItem('pqb.selection')).toBeNull()
  })

  it('ends the Selection even when the logout request fails', async () => {
    await renderSignedIn()
    api.auth.logout.mockRejectedValue(new Error('network'))
    await userEvent.click(screen.getByRole('button', { name: 'Log out' }))
    await waitFor(() => expect(sessionStorage.getItem('pqb.selection')).toBeNull())
  })
})
