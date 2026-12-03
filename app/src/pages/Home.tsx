import { type FormEvent, useState } from 'react'
import { Mascot } from '../app/mascot'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { myGames, client } from '../app/session'
import { Working } from '../app/suspense'
import { Busy, ErrorNote } from '../app/ui'
import { useAction } from '../app/useGame'
import { Phase } from '../lib/client'

export default function Home() {
  const [params] = useSearchParams()
  const [pin, setPin] = useState(params.get('pin') ?? '')
  const [nickname, setNickname] = useState('')
  const [problem, setProblem] = useState<string | null>(null)
  const { busy, error, run } = useAction()
  const navigate = useNavigate()
  const games = myGames.list()

  async function join(e: FormEvent) {
    e.preventDefault()
    setProblem(null)
    const name = nickname.trim()
    if (!/^\d{6}$/.test(pin)) return setProblem('A game PIN has six digits.')
    if (!name) return setProblem('Pick a nickname so others can see you on the board.')
    await run('Finding the game', async () => {
      const c = client()
      const gameId = await c.gameOfPin(Number(pin))
      if (gameId === 0n) throw new Error('No game uses that PIN. Check it with your host.')
      const [game, state] = await Promise.all([c.getGame(gameId), c.playerState(gameId)])
      if (game.host.toLowerCase() === c.address.toLowerCase()) return navigate(`/host/${gameId}`)
      if (!state.joined) {
        if (game.phase !== Phase.Lobby) throw new Error('That game has already started.')
        await c.joinGame(gameId, name)
      }
      myGames.add({ id: gameId.toString(), pin: game.pin, name: game.name, role: 'player' })
      navigate(`/play/${gameId}`)
    })
  }

  return (
    <main className="narrow">
      {busy && (
        <Working
          title="Saving your seat."
          tips={[
            'A wallet was made for you on this device. No sign-up, no gas.',
            'The contract is drawing a private shuffle that only you can read.',
            'Your answers will be encrypted before they leave this screen.',
          ]}
        />
      )}
      <div className="stack loose">
        <div className="stack">
          <Mascot mood="wave" size={120} label="Dial, the Trivault mascot, waving" />
          <h1>Quiz night, with the answers locked in a vault.</h1>
          <p className="lede">
            Answers, scores and the prize stay encrypted on-chain. You only need a PIN: no wallet to install, no gas to pay.
          </p>
        </div>

        <form className="card stack" onSubmit={join}>
          <label className="field">
            Game PIN
            <input
              className="input pin"
              inputMode="numeric"
              autoComplete="off"
              placeholder="000000"
              maxLength={6}
              value={pin}
              onChange={(e) => setPin(e.target.value.replace(/\D/g, ''))}
            />
          </label>
          <label className="field">
            Nickname
            <input className="input" maxLength={20} placeholder="Ada" value={nickname} onChange={(e) => setNickname(e.target.value)} />
          </label>
          <ErrorNote message={problem ?? error} />
          <button className="btn big" disabled={!!busy}>
            {busy ? <Busy>{busy}…</Busy> : 'Join game'}
          </button>
        </form>

        <div className="panel row spread">
          <div>
            <h3>Running the quiz?</h3>
            <p className="quiet">Write the questions, lock a prize, share the PIN.</p>
          </div>
          <Link className="btn plain" to="/host/new">
            Host a game
          </Link>
        </div>

        {games.length > 0 && (
          <div className="stack">
            <h3>Your games on this device</h3>
            <div className="chips">
              {games.map((g) => (
                <Link key={g.role + g.id} className="chip" to={`/${g.role === 'host' ? 'host' : 'play'}/${g.id}`}>
                  {g.name || `Game ${g.pin}`} ({g.role === 'host' ? 'hosting' : 'playing'})
                </Link>
              ))}
            </div>
          </div>
        )}
      </div>
    </main>
  )
}
