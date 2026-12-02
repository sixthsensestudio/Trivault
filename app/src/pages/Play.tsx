import { useEffect, useMemo, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { ANSWER_MARGIN, client, formatToken, picks, seedCache } from '../app/session'
import { Board, Busy, Countdown, ErrorNote, Podium, Sealed, describeRules } from '../app/ui'
import { useAction, useGame } from '../app/useGame'
import { decodeContent } from '../lib/bank'
import { type Winner, Phase } from '../lib/client'
import { layoutOf } from '../lib/shuffle'
import { Missing } from './Host'

export default function Play() {
  const gameId = BigInt(useParams().id ?? '0')
  const { game, players, now, error: netError, refresh } = useGame(gameId)
  const { busy, error, run } = useAction()
  const c = client()
  const [seed, setSeed] = useState<bigint | null>(() => seedCache.get(gameId))
  const [score, setScore] = useState<bigint | null>(null)
  const [pool, setPool] = useState<bigint | null>(null)
  const [winners, setWinners] = useState<Winner[]>([])
  const [prize, setPrize] = useState<bigint | null>(null)
  const [sent, setSent] = useState<number | null>(null) // round an answer was just sent for

  const me = players.find((p) => p.account.toLowerCase() === c.address.toLowerCase())
  const phase = game?.phase
  const round = game?.round ?? 0
  const myPicks = picks.get(gameId)

  // One private decryption gives the shuffle for the whole game.
  useEffect(() => {
    if (!me || seed !== null) return
    let stop = false
    c.mySeed(gameId).then(
      (s) => {
        if (stop) return
        seedCache.set(gameId, s)
        setSeed(s)
      },
      () => undefined,
    )
    return () => {
      stop = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [!!me, seed])

  // Encrypt the four possible taps ahead of time, so answering is instant (also after a page reload).
  useEffect(() => {
    if (me) void c.warmUp()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [!!me])

  // The player's own score: decrypted privately whenever a round's results are in.
  useEffect(() => {
    if (!me || (phase !== Phase.Ready && phase !== Phase.Finished) || round === 0) return
    c.myScore(gameId).then(setScore, () => undefined)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [!!me, phase, round])

  useEffect(() => {
    if (phase === undefined) return
    c.poolSize(gameId, false).then(setPool, () => undefined)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase === Phase.Lobby])

  useEffect(() => {
    if (phase !== Phase.Finished) return
    c.getWinners(gameId).then((w) => {
      setWinners(w)
      const mine = w.find((x) => x.player.toLowerCase() === c.address.toLowerCase())
      if (mine && BigInt(mine.prize) !== 0n) c.myPrize(mine.prize).then(setPrize, () => undefined)
    }, () => undefined)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase, game?.settled])

  const content = useMemo(() => (game ? decodeContent(game.content) : null), [game?.content]) // eslint-disable-line react-hooks/exhaustive-deps
  const layout = useMemo(() => (seed !== null && round > 0 ? layoutOf(seed, round) : null), [seed, round])

  if (!game) return <main className="narrow">{netError ? <ErrorNote message={netError} /> : <Busy>Loading the game…</Busy>}</main>
  if (game.phase === Phase.None) return <Missing />
  if (players.length > 0 && !me && game.phase !== Phase.Lobby) return <Spectator />
  if (!me) {
    return (
      <main className="narrow">
        <div className="card stack">
          <h2>You have not joined this game</h2>
          <Link className="btn" to={`/?pin=${game.pin}`}>
            Join with PIN {game.pin}
          </Link>
        </div>
      </main>
    )
  }

  const rules = describeRules(game)
  const answered = me.answered || sent === round
  const secondsLeft = game.deadline - ANSWER_MARGIN - now
  const overdue = now - game.deadline

  async function tap(position: number) {
    if (!layout) return
    const option = layout[position]
    const ok = await run('Sending your sealed answer', async () => {
      await c.submitAnswer(gameId, position)
      picks.set(gameId, round, option)
      setSent(round)
    })
    if (ok) void refresh()
  }

  const myPick = myPicks[round]
  const gotIt = game.answerRevealed && myPick !== undefined ? myPick === game.answer : null

  return (
    <main className="narrow">
      <div className="stack loose">
        {game.phase === Phase.Lobby && (
          <div className="stack center">
            <h1>You're in, {me.nickname}.</h1>
            <p className="lede">Waiting for the host to start {game.name ? `“${game.name}”` : 'the game'}.</p>
            <div className="panel stack" style={{ width: '100%', textAlign: 'left' }}>
              <dl className="facts">
                <div>
                  <dt>Prize pool</dt>
                  <dd>{pool !== null ? `${formatToken(pool)} cUSDT` : <Sealed label="prize sealed" />}</dd>
                </div>
                <div>
                  <dt>Prize split</dt>
                  <dd>{rules.split}</dd>
                </div>
                <div>
                  <dt>Rounds</dt>
                  <dd>
                    {game.rounds}, {game.roundDuration}s each
                  </dd>
                </div>
                <div>
                  <dt>Leaderboard</dt>
                  <dd>{rules.leaderboard}</dd>
                </div>
                <div>
                  <dt>Ties</dt>
                  <dd>{rules.tie}</dd>
                </div>
              </dl>
            </div>
            <div className="chips" style={{ justifyContent: 'center' }}>
              {players.map((p) => (
                <span key={p.account} className={`chip ${p.account === me.account ? 'me' : ''}`}>
                  {p.nickname}
                </span>
              ))}
            </div>
            <p className="quiet">{seed === null ? 'Decrypting your private shuffle…' : 'Your private shuffle is ready.'}</p>
          </div>
        )}

        {game.phase === Phase.Ready && game.round === 0 && (
          <div className="stack center">
            <h1>Get ready.</h1>
            <p className="lede">The first question is being drawn.</p>
          </div>
        )}

        {game.phase === Phase.Open && content && (
          <div className="stack">
            <h3>
              Question {game.round} of {game.rounds}
            </h3>
            <p className="question">{content.text}</p>
            {!layout ? (
              <Busy>Decrypting your private shuffle…</Busy>
            ) : (
              <div className="options">
                {layout.map((option, position) => (
                  <button
                    key={position}
                    className={`option ${answered && myPick !== option ? 'dim' : ''} ${answered && myPick === option ? 'picked' : ''}`}
                    disabled={answered || !!busy || secondsLeft <= 0}
                    onClick={() => void tap(position)}
                  >
                    {content.options[option]}
                  </button>
                ))}
              </div>
            )}
            {answered ? (
              <p className="result-banner">Locked in. Nobody can see what you picked.</p>
            ) : secondsLeft > 0 ? (
              <Countdown secondsLeft={secondsLeft} total={game.roundDuration - ANSWER_MARGIN} />
            ) : (
              <p className="result-banner">Time is up.</p>
            )}
            {busy && <Busy>{busy}…</Busy>}
            {overdue > 25 && (
              <button className="btn plain" disabled={!!busy} onClick={() => void run('Closing the round', () => c.closeRound(gameId))}>
                Close the round
              </button>
            )}
            <p className="quiet">Your options are in an order only you have, so positions mean nothing to anyone else.</p>
          </div>
        )}

        {game.phase === Phase.Reveal && (
          <div className="stack center">
            <h1>{game.finalPending ? 'Unsealing the final scores.' : 'Unsealing the answer.'}</h1>
            <Busy>The contract is checking the decryption proof…</Busy>
            {now - game.lastActivity > 40 && (
              <button className="btn plain" disabled={!!busy} onClick={() => void run('Unsealing the results', () => c.publishResults(gameId))}>
                Unseal the results
              </button>
            )}
          </div>
        )}

        {game.phase === Phase.Ready && game.round > 0 && (
          <div className="stack">
            <h3>
              After question {game.round} of {game.rounds}
            </h3>
            {gotIt !== null ? (
              <p className={`result-banner ${gotIt ? 'right' : 'wrong'}`}>{gotIt ? 'Correct. 100 points.' : 'Not this time.'}</p>
            ) : (
              <p className="result-banner">You did not answer this one.</p>
            )}
            {content && game.answerRevealed && (
              <div className="card stack flat">
                <p className="quiet">{content.text}</p>
                <p className="question">{content.options[game.answer]}</p>
              </div>
            )}
            <div className="card stack">
              <h3>Standings</h3>
              <Board game={game} players={players} me={c.address} myScore={score} />
              {game.scoresRound === 0 && <p className="quiet">The host sealed the leaderboard until the end. Your own score is decrypted only for you.</p>}
            </div>
            <p className="quiet">Waiting for the host to open the next question.</p>
            {now - game.lastActivity > 15 * 60 && (
              <button className="btn plain" disabled={!!busy} onClick={() => void run('Ending the game', () => c.endEarly(gameId))}>
                The host left: end the game and pay out
              </button>
            )}
          </div>
        )}

        {game.phase === Phase.Finished && (
          <div className="stack loose">
            <h1>{winners.some((w) => w.player.toLowerCase() === c.address.toLowerCase()) ? `You're on the podium, ${me.nickname}.` : 'Final podium.'}</h1>
            <Podium players={players} winners={winners} />
            {winners.some((w) => w.player.toLowerCase() === c.address.toLowerCase()) && (
              <p className="result-banner right">
                {prize !== null
                  ? `The vault paid ${formatToken(prize)} cUSDT to your wallet.`
                  : game.settled || pool !== null
                    ? 'Your prize is on its way from the vault…'
                    : 'You won. This game had no prize pool.'}
              </p>
            )}
            <div className="card stack">
              <h3>Final standings</h3>
              <Board game={game} players={players} me={c.address} myScore={score} />
            </div>
            <Link className="btn plain" to="/">
              Play another game
            </Link>
          </div>
        )}

        {game.phase === Phase.Cancelled && (
          <div className="card stack">
            <h2>The host cancelled this game</h2>
            <Link className="btn" to="/">
              Back to start
            </Link>
          </div>
        )}

        <ErrorNote message={error ?? netError} />
      </div>
    </main>
  )
}

function Spectator() {
  return (
    <main className="narrow">
      <div className="card stack">
        <h2>This game has already started</h2>
        <p>You can only join while a game is in its lobby. Ask the host for the next PIN.</p>
        <Link className="btn" to="/">
          Back to start
        </Link>
      </div>
    </main>
  )
}
