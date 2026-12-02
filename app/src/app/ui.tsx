import { type ReactNode, useRef } from 'react'
import type { Address } from 'viem'
import type { Game, PlayerInfo, Winner } from '../lib/client'
import { useCountUp, useFlip } from './fx'
import { Avatar } from './mascot'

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

function Score({ value }: { value: number }) {
  return <>{useCountUp(value)}</>
}

/**
 * Standings: real scores once the contract has revealed them, redaction bars until then.
 * Rows slide to their new places and scores count up whenever the standings change.
 */
export function Board({ game, players, me, myScore }: { game: Game; players: PlayerInfo[]; me?: Address; myScore?: bigint | null }) {
  const open = game.scoresRound > 0
  const rows = open ? ranked(players) : players.map((p, joinOrder) => ({ ...p, joinOrder }))
  const list = useRef<HTMLOListElement>(null)
  useFlip(list, rows.map((p) => p.account).join())
  return (
    <ol className="board" ref={list}>
      {rows.map((p, i) => {
        const mine = me && p.account.toLowerCase() === me.toLowerCase()
        return (
          <li key={p.account} data-flip={p.account} className={`${mine ? 'me' : ''} ${open && i === 0 && p.score > 0 ? 'lead' : ''}`}>
            <span className="rank">{open ? i + 1 : '–'}</span>
            <Avatar address={p.account} size={30} />
            <span className="who">
              {p.nickname}
              {mine ? ' (you)' : ''}
            </span>
            <span className="score">
              {open ? <Score value={p.score} /> : mine && myScore != null ? `${myScore} (only you see this)` : <Sealed label="score sealed" />}
            </span>
          </li>
        )
      })}
    </ol>
  )
}

/**
 * The podium. `revealed` is how many places have stepped up so far, third place first:
 * 0 shows three covered blocks, 3 shows everyone.
 */
export function Podium({ players, winners, revealed = 3 }: { players: PlayerInfo[]; winners: Winner[]; revealed?: number }) {
  const top = ranked(players).slice(0, 3)
  const slots = [top[1], top[0], top[2]]
  const classes = ['p2', 'p1', 'p3']
  const labels = ['2', '1', '3']
  const shownAt = [2, 3, 1] // second place shows at step 2, first at step 3, third at step 1
  const paid = (account: Address) => winners.some((w) => w.player.toLowerCase() === account.toLowerCase())
  return (
    <div className="podium">
      {slots.map((p, i) => {
        const up = revealed >= shownAt[i]
        return (
          <div key={i} className={`${classes[i]} ${up ? 'up' : 'covered'}`}>
            {p && up ? (
              <>
                <Avatar address={p.account} size={i === 1 ? 64 : 48} />
                <span className="name">{p.nickname}</span>
                <span className="quiet">
                  {p.score} pts{paid(p.account) ? ', prize paid' : ''}
                </span>
              </>
            ) : (
              <span className="quiet">{p ? '?' : '\u00a0'}</span>
            )}
            <div className="block">{labels[i]}</div>
          </div>
        )
      })}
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
