import { useEffect, useRef, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { Confetti, Scene, TimerRing, useElapsed } from '../app/fx'
import { Avatar, Mascot } from '../app/mascot'
import { ANSWER_MARGIN, client, formatToken, hostBank, thinkingTime } from '../app/session'
import { music, sfx } from '../app/sound'
import { Doors, Unredact, VaultCrack } from '../app/suspense'
import { Board, Busy, ErrorNote, LETTERS, Podium, describeRules } from '../app/ui'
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


  // ---- the show: music, sounds and staged reveals that follow the game's phases ----
  const [burst, setBurst] = useState(0)
  const sceneKey = `${phase}-${round}`
  const elapsed = useElapsed(sceneKey)
  const podiumStep = phase !== Phase.Finished ? 0 : elapsed > 4400 ? 3 : elapsed > 2800 ? 2 : elapsed > 1200 ? 1 : 0
  const joined = players.length
  const sealedCount = game?.answers ?? 0

  const hostTick = phase === Phase.Open && game ? Math.min(thinkingTime(game.roundDuration), game.deadline - ANSWER_MARGIN - now) : 99
  const allIn = !!game && joined > 0 && sealedCount >= joined
  // Players' clocks start a few seconds after the host's, so the question stays up a little longer.
  const cracking = phase === Phase.Reveal || (phase === Phase.Open && (allIn || hostTick <= -4))
  const starting = phase === Phase.Lobby && busy === 'Starting the game'
  const drawing = starting || (phase === Phase.Ready && (round === 0 || busy === 'Opening the next question'))
  useEffect(() => {
    if (!isHost) return
    music.play(phase === Phase.Lobby ? 'lobby' : cracking || drawing ? 'suspense' : phase === Phase.Open ? 'think' : null)
  }, [phase, cracking, drawing, isHost])
  useEffect(() => () => music.play(null), [])
  useEffect(() => {
    if (!isHost) return
    if (phase === Phase.Open) {
      sfx.whoosh()
      ;[0, 1, 2, 3].forEach((i) => setTimeout(() => sfx.pop(i), 150 + i * 110))
    }
    if (phase !== Phase.Ready || round === 0) return
    const timer = setTimeout(() => sfx.correct(), 900) // as the vault doors finish opening
    return () => clearTimeout(timer)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sceneKey, isHost])
  useEffect(() => {
    if (isHost && phase === Phase.Lobby && joined > 0) sfx.join()
  }, [joined, isHost, phase])
  useEffect(() => {
    if (isHost && phase === Phase.Open && sealedCount > 0) sfx.lock()
  }, [sealedCount, isHost, phase])
  useEffect(() => {
    if (podiumStep === 0) return
    sfx.place(4 - podiumStep)
    if (podiumStep === 3) {
      sfx.fanfare()
      setBurst((b) => b + 1)
    }
  }, [podiumStep])
  useEffect(() => {
    if (hostTick <= 5 && hostTick > 0) sfx.tick(hostTick <= 2)
    if (hostTick === 0) sfx.timeUp()
  }, [hostTick])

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
  const thinking = thinkingTime(game.roundDuration)
  const thinkLeft = Math.min(thinking, game.deadline - ANSWER_MARGIN - now)
  const joinUrl = `${location.origin}/?pin=${game.pin}`
  const lastRound = game.round === game.rounds

  return (
    <main>
      <Confetti burst={burst} />
      <div className="host-grid">
        <div className="stack loose">
          {game.phase === Phase.Lobby && !starting && (
            <Scene>
              <p className="lede">Join at {location.host} with the PIN</p>
              <div className="pin-display">{game.pin}</div>
              <div className="row" style={{ justifyContent: 'center' }}>
                <button className="btn plain small" onClick={() => void navigator.clipboard?.writeText(joinUrl)}>
                  Copy join link
                </button>
              </div>
              <div className="lobby-stage">
                <Mascot mood={players.length ? 'wave' : 'idle'} size={150} label="Dial, the Trivault mascot" />
                <div className="crowd big">
                  {players.length === 0 && <p className="quiet">Nobody yet. Share the PIN.</p>}
                  {players.map((p) => (
                    <span key={p.account} className="player-chip">
                      <Avatar address={p.account} size={36} />
                      {p.nickname}
                    </span>
                  ))}
                </div>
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
            </Scene>
          )}

          {drawing && (
            <VaultCrack
              id={`draw-${gameId}-${game.round + 1}`}
              title={game.round === 0 ? 'Drawing the first question.' : `Drawing question ${game.round + 1}.`}
              steps={[
                game.round === 0 ? { label: game.phase === Phase.Ready ? 'Seats locked' : 'Locking the seats', done: game.phase === Phase.Ready } : { label: 'Scores banked', after: 600 },
                { label: 'Question drawn with sealed randomness', after: 2600 },
                { label: 'Network unseals the draw', after: 9000 },
                { label: 'Question opens', done: false },
              ]}
              tips={[
                'Nobody knows which question comes up. Not even you.',
                'Every player gets the four options in a private order.',
                'Answers are encrypted on each player\'s device before they leave it.',
              ]}
            />
          )}

          {game.phase === Phase.Open && content && !cracking && (
            <div className="stack">
              <div className="row spread">
                <span className="round-tag">
                  Question {game.round} of {game.rounds}
                </span>
                {thinkLeft > 0 ? <TimerRing secondsLeft={thinkLeft} total={thinking} /> : <span className="chip">Collecting the last answers…</span>}
              </div>
              <p className="question big">
                <Unredact text={content.text} />
              </p>
              <div className="options pop">
                {content.options.map((o, i) => (
                  <div key={i} className="option static neutral" style={{ animationDelay: `${i * 110}ms` }}>
                    <span className="slot">{LETTERS[i]}</span>
                    {o}
                  </div>
                ))}
              </div>
              <div className="answer-meter">
                <div className="crowd">
                  {players.map((p) => (
                    <span key={p.account} className={`face ${p.answered ? 'in' : ''}`} title={p.nickname}>
                      <Avatar address={p.account} size={38} sealed={p.answered} />
                    </span>
                  ))}
                </div>
                <strong>
                  {game.answers} of {players.length} answers sealed
                </strong>
              </div>
              <p className="quiet">Each player sees these four options in a different order, and nobody sees who picked what.</p>
              <div>
                <button className="btn plain" disabled={!!busy} onClick={() => void act('Closing the round', () => c.closeRound(gameId))}>
                  Close round now
                </button>
              </div>
            </div>
          )}

          {cracking && (
            <div className="stack">
              <span className="round-tag">
                Question {game.round} of {game.rounds}
              </span>
              {content && <p className="question">{content.text}</p>}
              <VaultCrack
                id={`crack-${gameId}-${game.round}`}
                title={game.finalPending ? 'Cracking open the final scores.' : 'Cracking open the answer.'}
                steps={[
                  {
                    label: allIn || game.phase === Phase.Reveal ? 'Every answer is sealed' : `Sealed answers coming in: ${game.answers} of ${players.length}`,
                    done: allIn || game.phase === Phase.Reveal || now > game.deadline,
                  },
                  { label: 'Round closed', done: game.phase === Phase.Reveal },
                  { label: 'Network unseals the result', done: game.phase === Phase.Reveal && elapsed > 7000 },
                  { label: 'Contract checks the proof', done: false },
                ]}
                tips={[
                  'Only the right answer gets decrypted. Who picked what stays sealed for good.',
                  'The contract checks a proof before it believes the result.',
                  'Scores are added up while still encrypted.',
                ]}
              />
            </div>
          )}

          {game.phase === Phase.Ready && game.round > 0 && !drawing && (
            <div className="stack">
              <Doors key={sceneKey} />
              <span className="round-tag">
                After question {game.round} of {game.rounds}
              </span>
              {content && game.answerRevealed && (
                <>
                  <p className="question">{content.text}</p>
                  <div className="options">
                    {content.options.map((o, i) => (
                      <div key={i} className={`option static neutral ${i === game.answer ? 'correct' : 'dim'}`}>
                        <span className="slot">{LETTERS[i]}</span>
                        {o}
                      </div>
                    ))}
                  </div>
                </>
              )}
              {elapsed > 1800 && (
                <div className="card stack slide-in">
                  <h3>Standings</h3>
                  <Board game={game} players={players} />
                  {game.scoresRound === 0 && <p className="quiet">Scores are sealed until the podium. Not even you can read them.</p>}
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
              <Doors key={sceneKey} />
              <h1>Final podium</h1>
              <Podium players={players} winners={winners} revealed={podiumStep} />
              {podiumStep >= 3 && (
                <p className="lede slide-in">
                  {pool == null
                    ? 'No prize was locked for this game.'
                    : game.settled
                      ? winners.length
                        ? 'The vault has paid the winners. Amounts stay encrypted: each winner decrypts their own.'
                        : 'Nobody scored, so the vault returned the prize to you.'
                      : 'Paying the winners from the vault.'}
                </p>
              )}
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

          {busy && !cracking && !drawing && <Busy>{busy}…</Busy>}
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
