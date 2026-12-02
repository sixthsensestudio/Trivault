import { useCallback, useEffect, useRef, useState } from 'react'
import { type Game, type PlayerInfo, explain } from '../lib/client'
import { POLL_MS, client } from './session'

export type GameState = {
  game: Game | null
  players: PlayerInfo[]
  /** Seconds on the chain's clock, extrapolated between polls. */
  now: number
  error: string | null
  refresh: () => Promise<void>
}

/** Follows a game by polling the contract. Every screen is derived from this. */
export function useGame(gameId: bigint | null): GameState {
  const [game, setGame] = useState<Game | null>(null)
  const [players, setPlayers] = useState<PlayerInfo[]>([])
  const [error, setError] = useState<string | null>(null)
  const [now, setNow] = useState(() => Math.floor(Date.now() / 1000))
  const offset = useRef(0)

  const refresh = useCallback(async () => {
    if (gameId === null) return
    try {
      const c = client()
      const [g, p, chainNow] = await Promise.all([c.getGame(gameId), c.getPlayers(gameId), c.chainTime()])
      // Blocks only tick every few seconds; never let the chain clock run behind the device clock's pace.
      offset.current = Math.max(offset.current, chainNow - Math.floor(Date.now() / 1000))
      setGame(g)
      setPlayers(p)
      setError(null)
    } catch {
      setError('Cannot reach the network. Retrying.')
    }
  }, [gameId])

  useEffect(() => {
    void refresh()
    const poll = setInterval(() => void refresh(), POLL_MS)
    const tick = setInterval(() => setNow(Math.floor(Date.now() / 1000) + offset.current), 250)
    return () => {
      clearInterval(poll)
      clearInterval(tick)
    }
  }, [refresh])

  return { game, players, now, error, refresh }
}

/** Runs an async action with a busy flag and a readable error. */
export function useAction() {
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const lock = useRef(false)
  const run = useCallback(async (label: string, fn: () => Promise<unknown>) => {
    if (lock.current) return false
    lock.current = true
    setBusy(label)
    setError(null)
    try {
      await fn()
      return true
    } catch (e) {
      setError(explain(e))
      return false
    } finally {
      lock.current = false
      setBusy(null)
    }
  }, [])
  return { busy, error, run, clearError: () => setError(null) }
}
