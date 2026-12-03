import { useEffect, useMemo, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { Confetti, Glyph, Scene, TimerRing, useElapsed } from '../app/fx'
import { Avatar, Mascot } from '../app/mascot'
import { ANSWER_MARGIN, client, formatToken, picks, seedCache, thinkingTime } from '../app/session'
import { music, sfx } from '../app/sound'
import { Doors, SealScene, Unredact, VaultCrack } from '../app/suspense'
import { Board, Busy, ErrorNote, Podium, Sealed, describeRules } from '../app/ui'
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

  // ---- the show: stages, sounds and bursts that follow the game's phases ----
  const [shownAt, setShownAt] = useState<number | null>(null) // chain time the answers appeared
  const [chosen, setChosen] = useState<number | null>(null)
  const [burst, setBurst] = useState(0)
  const sceneKey = `${phase}-${round}`
  const elapsed = useElapsed(sceneKey)
  const hasAnswered = !!me?.answered || sent === round
  const INTRO_MS = 2600
  const stage: 'intro' | 'answers' = phase === Phase.Open && elapsed < INTRO_MS && (game ? game.deadline - ANSWER_MARGIN - now > 8 : false) && !hasAnswered ? 'intro' : 'answers'
  const podiumStep = phase !== Phase.Finished ? 0 : elapsed > 4400 ? 3 : elapsed > 2800 ? 2 : elapsed > 1200 ? 1 : 0
  const wasRight = !!game && game.answerRevealed && myPicks[round] !== undefined ? myPicks[round] === game.answer : null

  useEffect(() => {
    setShownAt(null)
    setChosen(null)
  }, [sceneKey])

  useEffect(() => {
    if (phase === Phase.Open && stage === 'answers' && shownAt === null) {
      setShownAt(now)
      if (!hasAnswered) [0, 1, 2, 3].forEach((i) => setTimeout(() => sfx.pop(i), i * 110))
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase, stage])

  // Once the round is over for this player, the wait for the result is staged as cracking the vault.
  const allIn = !!game && players.length > 0 && game.answers >= players.length
  const myClock = game ? Math.min(game.deadline - ANSWER_MARGIN, (shownAt ?? now) + thinkingTime(game.roundDuration)) - now : 99
  const cracking = phase === Phase.Reveal || (phase === Phase.Open && stage === 'answers' && (hasAnswered ? allIn || myClock <= 0 : myClock <= -3))

  // Music follows the phase.
  useEffect(() => {
    if (!me) return
    music.play(
      phase === Phase.Lobby ? 'lobby' : cracking || (phase === Phase.Ready && round === 0) ? 'suspense' : phase === Phase.Open && !hasAnswered ? 'think' : null,
    )
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase, round, hasAnswered, cracking, !!me])
  useEffect(() => () => music.play(null), [])
  const crowd = players.length
  useEffect(() => {
    if (me && phase === Phase.Lobby && crowd > 1) sfx.join()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [crowd])

  // One-off sounds when a scene begins.
  useEffect(() => {
    if (!me) return
    if (phase === Phase.Open) sfx.whoosh()
    if (phase !== Phase.Ready || round === 0) return
    // The verdict lands as the vault doors finish opening.
    const timer = setTimeout(() => {
      if (wasRight === true) {
        sfx.correct()
        setBurst((b) => b + 1)
      } else if (wasRight === false) sfx.wrong()
    }, 900)
    return () => clearTimeout(timer)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sceneKey, !!me])

  // The podium steps up one place at a time.
  useEffect(() => {
    if (podiumStep === 0) return
    sfx.place(4 - podiumStep)
    if (podiumStep === 3) {
      sfx.fanfare()
      setBurst((b) => b + 1)
    }
  }, [podiumStep])

  // Ticks for the last seconds, and a sound when the vault pays.
  const ticking = phase === Phase.Open && stage === 'answers' && !hasAnswered && game ? Math.min(game.deadline - ANSWER_MARGIN, (shownAt ?? now) + thinkingTime(game.roundDuration)) - now : 99
  useEffect(() => {
    if (ticking <= 5 && ticking > 0) sfx.tick(ticking <= 2)
    if (ticking === 0) sfx.timeUp()
  }, [ticking])
  useEffect(() => {
    if (prize !== null) sfx.payout()
  }, [prize])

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
  const thinking = thinkingTime(game.roundDuration)
  const hardStop = game.deadline - ANSWER_MARGIN
  // The clock starts when the answers appear on this screen, and never runs past what the chain allows.
  const answerBy = shownAt !== null ? Math.min(hardStop, shownAt + thinking) : hardStop
  const secondsLeft = answerBy - now
  const overdue = now - game.deadline
  const onPodium = winners.some((w) => w.player.toLowerCase() === c.address.toLowerCase())

  async function tap(position: number) {
    if (!layout) return
    sfx.tap()
    const option = layout[position]
    setChosen(position)
    setTimeout(() => sfx.stamp(), 750)
    const ok = await run('Sending your sealed answer', async () => {
      await c.submitAnswer(gameId, position)
      picks.set(gameId, round, option)
      setSent(round)
      sfx.lock()
    })
    if (!ok) setChosen(null)
    if (ok) void refresh()
  }

  const myPick = myPicks[round]
  const gotIt = game.answerRevealed && myPick !== undefined ? myPick === game.answer : null
  const showOptions = stage === 'answers'

  return (
    <main className="narrow play">
      <Confetti burst={burst} />
      <div className="stack loose">
        {game.phase === Phase.Lobby && (
          <Scene>
            <Mascot mood="wave" size={150} label="Dial, the Trivault mascot, waving" />
            <h1>You're in, {me.nickname}.</h1>
            <p className="lede">Waiting for the host to start {game.name ? `“${game.name}”` : 'the game'}.</p>
            <div className="crowd">
              {players.map((p) => (
                <span key={p.account} className={`player-chip ${p.account === me.account ? 'me' : ''}`}>
                  <Avatar address={p.account} size={28} />
                  {p.nickname}
                </span>
              ))}
            </div>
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
                    {game.rounds}, {thinking}s to answer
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
            <p className="quiet">{seed === null ? 'Decrypting your private shuffle…' : 'Your private shuffle is ready.'}</p>
          </Scene>
        )}

        {game.phase === Phase.Ready && game.round === 0 && (
          <VaultCrack
            id={`draw-${gameId}-1`}
            title="Drawing the first question."
            steps={[
              { label: 'Seats locked', after: 600 },
              { label: 'Question drawn with sealed randomness', after: 2600 },
              { label: 'Network unseals the draw', after: 9000 },
              { label: 'Question opens', done: false },
            ]}
            tips={[
              'Nobody knows which question comes up. Not even the host.',
              'Your answer options are shuffled just for you.',
              'Your taps are being encrypted ahead of time, so answering is instant.',
            ]}
          />
        )}

        {game.phase === Phase.Open && content && !cracking && (
          <div className="stack">
            <div className="row spread">
              <span className="round-tag">
                Question {game.round} of {game.rounds}
              </span>
              {showOptions && !answered && chosen === null && secondsLeft > 0 && <TimerRing secondsLeft={secondsLeft} total={thinking} size={84} />}
            </div>
            <p className={`question ${stage === 'intro' ? 'intro' : ''}`}>{stage === 'intro' ? <Unredact text={content.text} /> : content.text}</p>

            {stage === 'intro' ? (
              <Scene tone="compact">
                <Mascot mood="think" size={120} />
                <p className="lede">Get ready…</p>
              </Scene>
            ) : !layout ? (
              <Busy>Decrypting your private shuffle…</Busy>
            ) : answered || (busy && chosen !== null) ? (
              <SealScene
                text={content.options[myPick ?? (chosen !== null ? layout[chosen] : 0)]}
                landed={answered}
                sealedCount={Math.max(game.answers, 1)}
                total={players.length}
              />
            ) : secondsLeft <= 0 && !busy ? (
              <Scene tone="compact">
                <Mascot mood="sad" size={120} />
                <p className="result-banner">Time is up.</p>
              </Scene>
            ) : (
              <div className={`options pop ${busy ? 'sending' : ''}`}>
                {layout.map((option, position) => (
                  <button
                    key={position}
                    className={`option ${chosen !== null && chosen !== position ? 'dim' : ''} ${chosen === position ? 'picked' : ''}`}
                    style={{ animationDelay: `${position * 110}ms` }}
                    disabled={answered || !!busy || secondsLeft <= 0}
                    onClick={() => void tap(position)}
                  >
                    <Glyph index={position} />
                    <span>{content.options[option]}</span>
                  </button>
                ))}
              </div>
            )}
            {busy && chosen === null && <Busy>{busy}…</Busy>}
            {overdue > 25 && (
              <button className="btn plain" disabled={!!busy} onClick={() => void run('Closing the round', () => c.closeRound(gameId))}>
                Close the round
              </button>
            )}
            {showOptions && !answered && chosen === null && secondsLeft > 0 && (
              <p className="quiet">Your options are in an order only you have, so positions mean nothing to anyone else.</p>
            )}
          </div>
        )}

        {cracking && (
          <div className="stack">
            <span className="round-tag">
              Question {game.round} of {game.rounds}
            </span>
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
              chip={answered ? 'Locked in: your answer is in the vault' : 'No answer from you this round'}
              tips={[
                'Only the right answer gets decrypted. Who picked what stays sealed for good.',
                'The contract checks a proof before it believes the result.',
                'Scores are added up while still encrypted.',
              ]}
            />
            {(overdue > 25 && game.phase === Phase.Open) && (
              <button className="btn plain" disabled={!!busy} onClick={() => void run('Closing the round', () => c.closeRound(gameId))}>
                Close the round
              </button>
            )}
            {game.phase === Phase.Reveal && now - game.lastActivity > 40 && (
              <button className="btn plain" disabled={!!busy} onClick={() => void run('Unsealing the results', () => c.publishResults(gameId))}>
                Unseal the results
              </button>
            )}
          </div>
        )}

        {game.phase === Phase.Ready && game.round > 0 && (
          <div className="stack">
            <Doors key={sceneKey} />
            <span className="round-tag">
              After question {game.round} of {game.rounds}
            </span>
            <Scene tone={`compact verdict ${gotIt === true ? 'right' : gotIt === false ? 'wrong' : ''}`}>
              <Mascot mood={gotIt === true ? 'cheer' : gotIt === false ? 'sad' : 'peek'} size={130} />
              {gotIt !== null ? (
                <p className={`result-banner ${gotIt ? 'right' : 'wrong'}`}>{gotIt ? 'Correct. 100 points.' : 'Not this time.'}</p>
              ) : (
                <p className="result-banner">You did not answer this one.</p>
              )}
              {gotIt && <span className="points-fly">+100</span>}
            </Scene>
            {elapsed > 1600 && content && game.answerRevealed && (
              <div className="card stack flat reveal-card">
                <p className="quiet">{content.text}</p>
                <p className="question">{content.options[game.answer]}</p>
              </div>
            )}
            {elapsed > 2800 && (
              <div className="card stack slide-in">
                <h3>Standings</h3>
                <Board game={game} players={players} me={c.address} myScore={score} />
                {game.scoresRound === 0 && <p className="quiet">The host sealed the leaderboard until the end. Your own score is decrypted only for you.</p>}
              </div>
            )}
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
            <Doors key={sceneKey} />
            <h1>{podiumStep < 3 ? 'And the podium is…' : onPodium ? `You're on the podium, ${me.nickname}.` : 'Final podium.'}</h1>
            <Podium players={players} winners={winners} revealed={podiumStep} />
            {podiumStep >= 3 && onPodium && (
              <p className="result-banner right slide-in">
                {prize !== null
                  ? `The vault paid ${formatToken(prize)} cUSDT to your wallet.`
                  : game.settled || pool !== null
                    ? 'Your prize is on its way from the vault…'
                    : 'You won. This game had no prize pool.'}
              </p>
            )}
            {podiumStep >= 3 && (
              <div className="card stack slide-in">
                <h3>Final standings</h3>
                <Board game={game} players={players} me={c.address} myScore={score} />
              </div>
            )}
            {podiumStep >= 3 && onPodium && prize !== null && (
              <Link className="btn" to="/wallet">
                Open your wallet
              </Link>
            )}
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
