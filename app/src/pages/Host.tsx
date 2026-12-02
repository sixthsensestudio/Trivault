import { useEffect, useRef, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { client, formatToken, hostBank } from '../app/session'
import { Board, Busy, Countdown, ErrorNote, LETTERS, Podium, describeRules } from '../app/ui'
import { useAction, useGame } from '../app/useGame'
import { decodeContent } from '../lib/bank'
import { type Winner, Phase } from '../lib/client'

export default function Host() {
  const gameId = BigInt(useParams().id ?? '0')
  const { game, players, now, error: netError, refresh } = useGame(gameId)
  const { busy, error, run } = useAction()
  const [pool, setPool] = useState<bigint | null | undefined>(undefined)
  const [winners, setWinners] = useState<Winner[]>([])
  const [topUp, setTopUp] = useState('100')
  const lastTry = useRef<Record<string, number>>({})
  const bank = hostBank.get(gameId)
  const c = client()

  const act = async (label: string, fn: () => Promise<unknown>) => {
    const ok = await run(label, fn)
    await refresh()
    return ok
  }

  /** Runs a step the host should not have to click for, at most once every few seconds per step. */
  const auto = (key: string, label: string, fn: () => Promise<unknown>) => {
    const t = Date.now()
    if (busy || t - (lastTry.current[key] ?? 0) < 9000) return
    lastTry.current[key] = t
    void act(label, fn)
  }

  const phase = game?.phase
  const round = game?.round ?? 0
  const isHost = !!game && game.host.toLowerCase() === c.address.toLowerCase()

  useEffect(() => {
    if (!game || !isHost) return
    if (phase === Phase.Ready && round === 0 && bank) auto('open0', 'Opening the first question', () => c.openRound(gameId, bank))
    if (phase === Phase.Open && (now > game.deadline || (players.length > 0 && game.answers === players.length))) {
      auto(`close${round}`, 'Closing the round', () => c.closeRound(gameId))
    }
    if (phase === Phase.Reveal) auto(`reveal${round}`, 'Unsealing the results', () => c.publishResults(gameId))
    if (phase === Phase.Finished && !game.settled) auto('pay', 'Paying the winners', () => c.processPayouts(gameId))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase, round, now, game?.answers, game?.settled, isHost, busy])

  useEffect(() => {
    if (!isHost || phase === undefined) return
    c.poolSize(gameId, true).then(setPool, () => setPool(undefined))
    if (phase === Phase.Finished) c.getWinners(gameId).then(setWinners, () => undefined)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isHost, phase, game?.settled])

  if (!game) return <main className="narrow">{netError ? <ErrorNote message={netError} /> : <Busy>Loading the game…</Busy>}</main>
  if (game.phase === Phase.None) return <Missing />
  if (!isHost) {
    return (
      <main className="narrow">
        <div className="card stack">
          <h2>This game is hosted from another wallet</h2>
          <p>Only the device that created the game can run it.</p>
          <Link className="btn" to={`/play/${gameId}`}>
            Open the player view
          </Link>
        </div>
      </main>
    )
  }

  const rules = describeRules(game)
  const content = decodeContent(game.content)
  const joinUrl = `${location.origin}/?pin=${game.pin}`
  const lastRound = game.round === game.rounds

  return (
    <main>
      <div className="host-grid">
        <div className="stack loose">
          {game.phase === Phase.Lobby && (
            <div className="stack center">
              <p className="lede">Join at {location.host} with the PIN</p>
              <div className="pin-display">{game.pin}</div>
              <div className="row" style={{ justifyContent: 'center' }}>
                <button className="btn plain small" onClick={() => void navigator.clipboard?.writeText(joinUrl)}>
                  Copy join link
                </button>
              </div>
              <button
                className="btn big"
                style={{ maxWidth: 420 }}
                disabled={!!busy || players.length === 0}
                onClick={() => void act('Starting the game', () => c.startGame(gameId))}
              >
                {players.length === 0 ? 'Waiting for players' : `Start with ${players.length} player${players.length > 1 ? 's' : ''}`}
              </button>
              {!bank && <ErrorNote message="This device does not hold this game's question bank, so it cannot open rounds." />}
            </div>
          )}

          {game.phase === Phase.Ready && game.round === 0 && (
            <div className="card stack">
              <h2>Drawing the first question</h2>
              <p>The contract drew a question with encrypted randomness. Fetching the proof and opening the round.</p>
            </div>
          )}

          {game.phase === Phase.Open && content && (
            <div className="stack">
              <div className="row spread">
                <h3>
                  Question {game.round} of {game.rounds}
                </h3>
                <span className="chip">
                  {game.answers} of {players.length} answered
                </span>
              </div>
              <p className="question">{content.text}</p>
              <div className="options">
                {content.options.map((o, i) => (
                  <div key={i} className="option static">
                    <span className="slot">{LETTERS[i]}</span>
                    {o}
                  </div>
                ))}
              </div>
              <p className="quiet">Each player sees these four options in a different order.</p>
              <Countdown secondsLeft={game.deadline - now} total={game.roundDuration} />
              <div>
                <button className="btn plain" disabled={!!busy} onClick={() => void act('Closing the round', () => c.closeRound(gameId))}>
                  Close round now
                </button>
              </div>
            </div>
          )}

          {game.phase === Phase.Reveal && (
            <div className="card stack">
              <h2>{game.finalPending ? 'Unsealing the final scores' : 'Unsealing the answer'}</h2>
              <p>The network is decrypting what this round reveals. The contract checks the proof before anything is shown.</p>
            </div>
          )}

          {game.phase === Phase.Ready && game.round > 0 && (
            <div className="stack">
              <h3>
                After question {game.round} of {game.rounds}
              </h3>
              {content && game.answerRevealed && (
                <div className="card stack flat">
                  <p className="quiet">{content.text}</p>
                  <p className="question">{content.options[game.answer]}</p>
                </div>
              )}
              <div className="row">
                <button
                  className="btn big"
                  style={{ maxWidth: 320 }}
                  disabled={!!busy || !bank}
                  onClick={() => void act('Opening the next question', () => c.openRound(gameId, bank!))}
                >
                  Next question
                </button>
                <button className="btn ghost" disabled={!!busy} onClick={() => void act('Ending the game', () => c.endEarly(gameId))}>
                  End game now
                </button>
              </div>
            </div>
          )}

          {game.phase === Phase.Finished && (
            <div className="stack loose">
              <h1>Final podium</h1>
              <Podium players={players} winners={winners} />
              <p className="lede">
                {pool == null
                  ? 'No prize was locked for this game.'
                  : game.settled
                    ? winners.length
                      ? 'The vault has paid the winners. Amounts stay encrypted: each winner decrypts their own.'
                      : 'Nobody scored, so the vault returned the prize to you.'
                    : 'Paying the winners from the vault.'}
              </p>
              <Link className="btn" style={{ maxWidth: 260 }} to="/host/new">
                Host another game
              </Link>
            </div>
          )}

          {game.phase === Phase.Cancelled && (
            <div className="card stack">
              <h2>Game cancelled</h2>
              <p>The prize pool was returned to your wallet.</p>
              <Link className="btn" to="/host/new">
                Host another game
              </Link>
            </div>
          )}

          {busy && <Busy>{busy}…</Busy>}
          <ErrorNote message={error ?? netError} />
          {!lastRound && game.phase === Phase.Open && <p className="quiet">The round closes by itself when time is up or everyone has answered.</p>}
        </div>

        <aside className="stack">
          <div className="panel stack">
            <h3>{game.name}</h3>
            <dl className="facts">
              <div>
                <dt>Prize pool</dt>
                <dd>{pool === undefined ? '…' : pool === null ? 'None' : `${formatToken(pool)} cUSDT`}</dd>
              </div>
              <div>
                <dt>Prize split</dt>
                <dd>{rules.split}</dd>
              </div>
              <div>
                <dt>Leaderboard</dt>
                <dd>{rules.leaderboard}</dd>
              </div>
              <div>
                <dt>Ties</dt>
                <dd>{rules.tie}</dd>
              </div>
              <div>
                <dt>Rounds</dt>
                <dd>
                  {game.rounds} from {game.bankSize} questions
                </dd>
              </div>
            </dl>
            {game.phase === Phase.Lobby && (
              <div className="stack">
                <label className="field">
                  {pool == null ? 'Lock a prize (test cUSDT)' : 'Add to the prize (test cUSDT)'}
                  <input className="input" type="number" min={1} value={topUp} onChange={(e) => setTopUp(e.target.value)} />
                </label>
                <div className="row">
                  <button
                    className="btn small"
                    disabled={!!busy || !(Number(topUp) > 0)}
                    onClick={() =>
                      void act('Locking the prize in the vault', async () => {
                        await c.fundGame(gameId, BigInt(Math.floor(Number(topUp) * 1_000_000)), { mintFirst: true, disclose: true })
                        setPool(await c.poolSize(gameId, true))
                      })
                    }
                  >
                    Lock in vault
                  </button>
                  <button className="btn small plain" disabled={!!busy} onClick={() => void act('Cancelling', () => c.cancelGame(gameId))}>
                    Cancel game
                  </button>
                </div>
              </div>
            )}
          </div>

          <div className="card stack">
            <h3>{game.phase === Phase.Lobby ? `Players (${players.length})` : 'Standings'}</h3>
            {players.length === 0 ? (
              <p className="quiet">Nobody yet. Share the PIN.</p>
            ) : game.phase === Phase.Lobby ? (
              <div className="chips">
                {players.map((p) => (
                  <span key={p.account} className="chip">
                    {p.nickname}
                  </span>
                ))}
              </div>
            ) : game.phase === Phase.Open ? (
              <div className="chips">
                {players.map((p) => (
                  <span key={p.account} className={`chip ${p.answered ? 'done' : ''}`}>
                    {p.nickname}
                    {p.answered ? ' ✓' : ''}
                  </span>
                ))}
              </div>
            ) : (
              <>
                <Board game={game} players={players} />
                {game.scoresRound === 0 && <p className="quiet">Scores are sealed until the podium. Not even you can read them.</p>}
              </>
            )}
          </div>
        </aside>
      </div>
    </main>
  )
}

export function Missing() {
  return (
    <main className="narrow">
      <div className="card stack">
        <h2>No such game</h2>
        <p>That game does not exist on this network.</p>
        <Link className="btn" to="/">
          Back to start
        </Link>
      </div>
    </main>
  )
}
