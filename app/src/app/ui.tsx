import type { ReactNode } from 'react'
import type { Address } from 'viem'
import type { Game, PlayerInfo, Winner } from '../lib/client'

export function Busy({ children }: { children: ReactNode }) {
  return (
    <span className="busy" role="status">
      <span className="spinner" aria-hidden />
      {children}
    </span>
  )
}

export function ErrorNote({ message }: { message: string | null }) {
  if (!message) return null
  return (
    <p className="notice error" role="alert">
      {message}
    </p>
  )
}

/** A number nobody can read yet. */
export function Sealed({ label = 'sealed' }: { label?: string }) {
  return <span className="sealed" role="img" aria-label={label} />
}

export function Countdown({ secondsLeft, total }: { secondsLeft: number; total: number }) {
  const left = Math.max(0, secondsLeft)
  const pct = total > 0 ? Math.min(100, (left / total) * 100) : 0
  return (
    <div className="stack" style={{ gap: '0.35rem' }}>
      <div className="row spread">
        <span className="quiet">Time left</span>
        <span className="clock" aria-live="off">
          {left}s
        </span>
      </div>
      <div className={`timer ${left <= 5 ? 'low' : ''}`} aria-hidden>
        <i style={{ width: `${pct}%` }} />
      </div>
    </div>
  )
}

export function ranked(players: PlayerInfo[]) {
  return players
    .map((p, joinOrder) => ({ ...p, joinOrder }))
    .sort((a, b) => b.score - a.score || a.totalTime - b.totalTime || a.joinOrder - b.joinOrder)
}

/** Standings: real scores once the contract has revealed them, redaction bars until then. */
export function Board({ game, players, me, myScore }: { game: Game; players: PlayerInfo[]; me?: Address; myScore?: bigint | null }) {
  const open = game.scoresRound > 0
  const rows = open ? ranked(players) : players.map((p, joinOrder) => ({ ...p, joinOrder }))
  return (
    <ol className="board">
      {rows.map((p, i) => {
        const mine = me && p.account.toLowerCase() === me.toLowerCase()
        return (
          <li key={p.account} className={mine ? 'me' : ''}>
            <span className="rank">{open ? i + 1 : '–'}</span>
            <span>
              {p.nickname}
              {mine ? ' (you)' : ''}
            </span>
            <span className="score">
              {open ? p.score : mine && myScore != null ? `${myScore} (only you see this)` : <Sealed label="score sealed" />}
            </span>
          </li>
        )
      })}
    </ol>
  )
}

export function Podium({ players, winners }: { players: PlayerInfo[]; winners: Winner[] }) {
  const top = ranked(players).slice(0, 3)
  const slots = [top[1], top[0], top[2]]
  const classes = ['p2', 'p1', 'p3']
  const labels = ['2', '1', '3']
  const paid = (account: Address) => winners.some((w) => w.player.toLowerCase() === account.toLowerCase())
  return (
    <div className="podium">
      {slots.map((p, i) => (
        <div key={i} className={classes[i]}>
          {p ? (
            <>
              <span className="name">{p.nickname}</span>
              <span className="quiet">
                {p.score} pts{paid(p.account) ? ', prize paid' : ''}
              </span>
            </>
          ) : (
            <span className="quiet">&nbsp;</span>
          )}
          <div className="block">{labels[i]}</div>
        </div>
      ))}
    </div>
  )
}

export const LETTERS = ['A', 'B', 'C', 'D']

export function describeRules(game: Game) {
  return {
    leaderboard: game.leaderboard === 0 ? 'Shown after every round' : 'Sealed until the podium',
    tie: game.tieBreak === 0 ? 'Tied players split the prize' : 'Fastest answers win ties',
    split: game.prizeBps.map((b) => `${b / 100}%`).join(' / '),
  }
}
