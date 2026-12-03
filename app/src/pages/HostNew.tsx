import { type FormEvent, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { ROUND_GRACE, client, hostBank, myGames } from '../app/session'
import { Working } from '../app/suspense'
import { Busy, ErrorNote } from '../app/ui'
import { useAction } from '../app/useGame'
import { type Question, SAMPLE_BANK, validateQuestion } from '../lib/bank'
import { Leaderboard, TieBreak } from '../lib/client'

const SPLITS: { label: string; hint: string; bps: number[] }[] = [
  { label: 'Winner takes all', hint: '100%', bps: [10000] },
  { label: 'Top two', hint: '70% / 30%', bps: [7000, 3000] },
  { label: 'Podium', hint: '60% / 30% / 10%', bps: [6000, 3000, 1000] },
]

const blank = (): Question => ({ text: '', options: ['', '', '', ''], answer: 0 })

export default function HostNew() {
  const navigate = useNavigate()
  const { busy, error, run } = useAction()
  const [problem, setProblem] = useState<string | null>(null)
  const [name, setName] = useState('Friday quiz')
  const [questions, setQuestions] = useState<Question[]>(() => SAMPLE_BANK.slice(0, 8).map((q) => ({ ...q, options: [...q.options] })))
  const [rounds, setRounds] = useState(5)
  const [seconds, setSeconds] = useState(20)
  const [leaderboard, setLeaderboard] = useState<number>(Leaderboard.EveryRound)
  const [tieBreak, setTieBreak] = useState<number>(TieBreak.SplitPrize)
  const [split, setSplit] = useState(2)
  const [prize, setPrize] = useState('100')
  const [disclose, setDisclose] = useState(true)

  const edit = (i: number, patch: Partial<Question>) => setQuestions((qs) => qs.map((q, k) => (k === i ? { ...q, ...patch } : q)))
  const editOption = (i: number, o: number, value: string) =>
    setQuestions((qs) =>
      qs.map((q, k) => (k === i ? { ...q, options: q.options.map((x, j) => (j === o ? value : x)) as Question['options'] } : q)),
    )

  async function create(e: FormEvent) {
    e.preventDefault()
    setProblem(null)
    const bank = questions.map((q) => ({ ...q, text: q.text.trim(), options: q.options.map((o) => o.trim()) as Question['options'] }))
    for (const [i, q] of bank.entries()) {
      const issue = validateQuestion(q)
      if (issue) return setProblem(`Question ${i + 1}: ${issue}`)
    }
    if (bank.length < rounds) return setProblem(`You asked for ${rounds} rounds but wrote ${bank.length} questions.`)
    const amount = Math.floor(Number(prize || '0') * 1_000_000)
    if (!Number.isFinite(amount) || amount < 0 || amount > 1_000_000 * 1_000_000) {
      return setProblem('The prize must be between 0 and 1,000,000 cUSDT.')
    }

    let created: bigint | null = null
    const ok = await run('Sealing the answer key', async () => {
      const c = client()
      const { gameId, pin, bank: sealed } = await c.createGame(
        { name: name.trim() || 'Trivault quiz', rounds, roundDuration: Math.max(20, seconds + ROUND_GRACE), leaderboard, tieBreak, prizeBps: SPLITS[split].bps },
        bank,
      )
      hostBank.set(gameId, sealed)
      myGames.add({ id: gameId.toString(), pin, name: name.trim(), role: 'host' })
      created = gameId
    })
    if (!ok || created === null) return
    if (amount > 0) {
      // The game exists either way; a failed deposit can be retried from the lobby.
      await run('Locking the prize in the vault', () => client().fundGame(created!, BigInt(amount), { mintFirst: true, disclose }))
    }
    navigate(`/host/${created}`)
  }

  return (
    <main>
      {busy && (
        <Working
          title={busy === 'Sealing the answer key' ? 'Building your vault.' : 'Locking the prize in the vault.'}
          tips={[
            'Every right answer is encrypted on this device before it leaves.',
            'The contract stores the key sealed. Not even you can read it back.',
            'Your players will need no wallet and no gas.',
          ]}
        />
      )}
      <form className="stack loose" onSubmit={create}>
        <div className="stack">
          <h1>Set up your game.</h1>
          <p className="lede">
            Correct answers are encrypted on this device before they leave it. Question texts stay hidden until each one is drawn.
          </p>
        </div>

        <section className="card stack">
          <h2>Questions</h2>
          <p className="quiet">
            Write more questions than rounds: the contract draws each round's question at random, so nobody knows which come up.
            Select the correct option for each.
          </p>
          <label className="field">
            Game name
            <input className="input" maxLength={64} value={name} onChange={(e) => setName(e.target.value)} />
          </label>
          {questions.map((q, i) => (
            <fieldset key={i} className="qedit">
              <div className="row spread">
                <legend className="quiet">Question {i + 1}</legend>
                <button type="button" className="btn small plain" onClick={() => setQuestions((qs) => qs.filter((_, k) => k !== i))}>
                  Remove
                </button>
              </div>
              <input
                className="prompt"
                type="text"
                aria-label={`Question ${i + 1} prompt`}
                placeholder="Type the question"
                value={q.text}
                onChange={(e) => edit(i, { text: e.target.value })}
              />
              <div className="opts">
                {q.options.map((o, j) => (
                  <label key={j} className="opt">
                    <input type="radio" name={`answer-${i}`} checked={q.answer === j} onChange={() => edit(i, { answer: j })} aria-label={`Option ${j + 1} is correct`} />
                    <input type="text" aria-label={`Question ${i + 1} option ${j + 1}`} placeholder={`Option ${j + 1}`} value={o} onChange={(e) => editOption(i, j, e.target.value)} />
                  </label>
                ))}
              </div>
            </fieldset>
          ))}
          <div>
            <button type="button" className="btn plain" disabled={questions.length >= 40} onClick={() => setQuestions((qs) => [...qs, blank()])}>
              Add a question
            </button>
          </div>
        </section>

        <section className="card stack">
          <h2>How the game runs</h2>
          <div className="row">
            <label className="field" style={{ flex: 1, minWidth: 140 }}>
              Rounds
              <input className="input" type="number" min={1} max={Math.min(20, questions.length)} value={rounds} onChange={(e) => setRounds(Number(e.target.value))} />
            </label>
            <label className="field" style={{ flex: 1, minWidth: 140 }}>
              Seconds to answer
              <input className="input" type="number" min={10} max={120} value={seconds} onChange={(e) => setSeconds(Number(e.target.value))} />
            </label>
          </div>

          <div className="stack" role="radiogroup" aria-label="Leaderboard">
            <h3>Leaderboard</h3>
            <div className="choice">
              <label>
                <input type="radio" name="lb" checked={leaderboard === Leaderboard.EveryRound} onChange={() => setLeaderboard(Leaderboard.EveryRound)} />
                <strong>Show after every round</strong>
                <span>Standings are decrypted and shown between questions.</span>
              </label>
              <label>
                <input type="radio" name="lb" checked={leaderboard === Leaderboard.FinalOnly} onChange={() => setLeaderboard(Leaderboard.FinalOnly)} />
                <strong>Seal until the end</strong>
                <span>Nobody sees the standings until the final podium. Players still see their own score.</span>
              </label>
            </div>
          </div>

          <div className="stack" role="radiogroup" aria-label="Ties">
            <h3>Ties</h3>
            <div className="choice">
              <label>
                <input type="radio" name="tie" checked={tieBreak === TieBreak.SplitPrize} onChange={() => setTieBreak(TieBreak.SplitPrize)} />
                <strong>Split the prize</strong>
                <span>Players on the same score share the places they occupy.</span>
              </label>
              <label>
                <input type="radio" name="tie" checked={tieBreak === TieBreak.FastestAnswers} onChange={() => setTieBreak(TieBreak.FastestAnswers)} />
                <strong>Fastest answers win</strong>
                <span>On equal scores, the lower total answer time ranks higher.</span>
              </label>
            </div>
          </div>
        </section>

        <section className="card stack">
          <h2>Prize</h2>
          <p className="quiet">
            The prize is locked in the vault as confidential cUSDT and paid to the winners' wallets when the game ends. On Sepolia
            this is test money: the app mints it for you.
          </p>
          <label className="field">
            Prize pool in test cUSDT (0 for no prize)
            <input className="input" type="number" min={0} step="1" value={prize} onChange={(e) => setPrize(e.target.value)} />
          </label>
          <div className="choice" role="radiogroup" aria-label="Prize split">
            {SPLITS.map((s, i) => (
              <label key={s.label}>
                <input type="radio" name="split" checked={split === i} onChange={() => setSplit(i)} />
                <strong>{s.label}</strong>
                <span>{s.hint}</span>
              </label>
            ))}
          </div>
          <label className="row" style={{ fontWeight: 600 }}>
            <input type="checkbox" checked={disclose} onChange={(e) => setDisclose(e.target.checked)} style={{ width: '1.2rem', height: '1.2rem' }} />
            Tell players how big the prize pool is
          </label>
        </section>

        <ErrorNote message={problem ?? error} />
        <button className="btn big" disabled={!!busy}>
          {busy ? <Busy>{busy}…</Busy> : 'Create game'}
        </button>
      </form>
    </main>
  )
}
