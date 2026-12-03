import { type FormEvent, useCallback, useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { type Hex, isAddress } from 'viem'
import { privateKeyToAccount } from 'viem/accounts'
import { Mascot } from '../app/mascot'
import { client, formatToken, wallet } from '../app/session'
import { sfx } from '../app/sound'
import { Working } from '../app/suspense'
import { Busy, ErrorNote } from '../app/ui'
import { useAction } from '../app/useGame'

/** "12.5" -> 12500000 (cUSDT has six decimals). Null when it is not a positive amount. */
function parseAmount(text: string): bigint | null {
  const match = /^(\d{1,9})(?:\.(\d{1,6}))?$/.exec(text.trim())
  if (!match) return null
  const value = BigInt(match[1]) * 1_000_000n + BigInt((match[2] ?? '').padEnd(6, '0'))
  return value > 0n ? value : null
}

export default function Wallet() {
  const c = client()
  const { busy, error, run } = useAction()
  const [balance, setBalance] = useState<bigint | null>(null)
  const [balanceError, setBalanceError] = useState(false)
  const [to, setTo] = useState('')
  const [amount, setAmount] = useState('')
  const [problem, setProblem] = useState<string | null>(null)
  const [sentNote, setSentNote] = useState<string | null>(null)
  const [copied, setCopied] = useState<string | null>(null)
  const [showKey, setShowKey] = useState(false)
  const [importing, setImporting] = useState('')

  const load = useCallback(() => {
    setBalanceError(false)
    c.myBalance().then(setBalance, () => setBalanceError(true))
  }, [c])
  useEffect(load, [load])

  const copy = (label: string, text: string) => {
    void navigator.clipboard?.writeText(text).then(() => {
      setCopied(label)
      setTimeout(() => setCopied(null), 1800)
    })
  }

  async function send(e: FormEvent) {
    e.preventDefault()
    setProblem(null)
    setSentNote(null)
    const recipient = to.trim()
    const value = parseAmount(amount)
    if (!isAddress(recipient)) return setProblem('That is not a wallet address. It starts with 0x and has 42 characters.')
    if (recipient.toLowerCase() === c.address.toLowerCase()) return setProblem('That is your own address.')
    if (value === null) return setProblem('Enter an amount above zero, with at most six decimals.')
    if (balance === null) return setProblem('Wait for your balance to load first.')
    if (value > balance) return setProblem(`You only have ${formatToken(balance)} cUSDT.`)
    const ok = await run('Sending', async () => {
      await c.sendTokens(recipient, value)
      setBalance(await c.myBalance())
    })
    if (ok) {
      sfx.payout()
      setSentNote(`Sent ${formatToken(value)} cUSDT to ${recipient.slice(0, 6)}…${recipient.slice(-4)}.`)
      setAmount('')
    }
  }

  function importKey(e: FormEvent) {
    e.preventDefault()
    setProblem(null)
    const text = importing.trim()
    const key = (text.startsWith('0x') ? text : `0x${text}`) as Hex
    let address: string
    try {
      if (!/^0x[0-9a-fA-F]{64}$/.test(key)) throw new Error('shape')
      address = privateKeyToAccount(key).address
    } catch {
      return setProblem('That is not a private key. It is 64 characters of 0-9 and a-f, with or without 0x.')
    }
    if (address.toLowerCase() === c.address.toLowerCase()) return setProblem('That is the wallet already on this device.')
    if (!confirm(`Replace this device's wallet with ${address.slice(0, 6)}…${address.slice(-4)}?\n\nThe current wallet is removed from this browser. Back up its key first if it holds anything.`)) return
    wallet.replace(key)
    location.assign('/wallet')
  }

  return (
    <main className="narrow">
      {busy && (
        <Working
          title="Sending from your wallet."
          tips={[
            'The amount is encrypted on this device before it leaves.',
            'Nobody watching the chain can see how much you sent.',
            'Gas is on us.',
          ]}
        />
      )}
      <div className="stack loose">
        <div className="stack">
          <h1>Your wallet.</h1>
          <p className="lede">Prizes land here. It was made on this device when you first opened Trivault.</p>
        </div>

        <div className="panel stack">
          <p className="quiet">Balance, decrypted only for you</p>
          {balance !== null ? (
            <p className="balance">
              {formatToken(balance)}
              <small>cUSDT</small>
            </p>
          ) : balanceError ? (
            <div className="row">
              <span>Could not decrypt your balance.</span>
              <button className="btn small plain" onClick={load}>
                Try again
              </button>
            </div>
          ) : (
            <Busy>Decrypting your balance…</Busy>
          )}
          <p className="mono">{c.address}</p>
          <div className="row">
            <button className="btn small plain" onClick={() => copy('address', c.address)}>
              {copied === 'address' ? 'Copied' : 'Copy address'}
            </button>
            <button className="btn small plain" disabled={balance === null && !balanceError} onClick={() => (setBalance(null), load())}>
              Refresh
            </button>
          </div>
          <p className="quiet">cUSDT is a test token on Sepolia with no monetary value.</p>
        </div>

        <form className="card stack" onSubmit={send}>
          <h3>Send cUSDT</h3>
          <label className="field">
            To address
            <input className="input" placeholder="0x…" value={to} onChange={(e) => setTo(e.target.value)} autoComplete="off" spellCheck={false} />
          </label>
          <label className="field">
            Amount
            <input className="input" inputMode="decimal" placeholder="0" value={amount} onChange={(e) => setAmount(e.target.value)} autoComplete="off" />
          </label>
          {balance !== null && balance > 0n && (
            <div>
              <button type="button" className="btn small plain" onClick={() => setAmount(formatTokenExact(balance))}>
                Send everything
              </button>
            </div>
          )}
          <button className="btn" disabled={!!busy || !balance}>
            {balance === 0n ? 'Nothing to send yet' : 'Send'}
          </button>
          {sentNote && (
            <p className="notice ok" role="status">
              {sentNote}
            </p>
          )}
          <p className="quiet">The amount stays encrypted on-chain. The receiver needs Trivault, or another app that supports confidential tokens, to see it.</p>
        </form>

        <div className="card stack">
          <h3>Back up this wallet</h3>
          <p>
            The key lives only in this browser. Clearing site data deletes it, and whatever the wallet holds with it. Save the key somewhere safe to open
            the same wallet on another device.
          </p>
          {showKey ? (
            <>
              <p className="mono">{wallet.key()}</p>
              <div className="row">
                <button className="btn small plain" onClick={() => copy('key', wallet.key())}>
                  {copied === 'key' ? 'Copied' : 'Copy key'}
                </button>
                <button className="btn small plain" onClick={() => setShowKey(false)}>
                  Hide
                </button>
              </div>
              <p className="quiet">Anyone with this key controls the wallet. Never paste it into a chat or a website you do not trust.</p>
            </>
          ) : (
            <div>
              <button className="btn small plain" onClick={() => setShowKey(true)}>
                Show private key
              </button>
            </div>
          )}
        </div>

        <form className="card stack" onSubmit={importKey}>
          <h3>Use a wallet from another device</h3>
          <label className="field">
            Private key
            <input className="input" type="password" placeholder="0x…" value={importing} onChange={(e) => setImporting(e.target.value)} autoComplete="off" spellCheck={false} />
          </label>
          <div>
            <button className="btn small plain" disabled={!importing.trim()}>
              Replace this device's wallet
            </button>
          </div>
        </form>

        <ErrorNote message={problem ?? error} />
        <div className="row" style={{ alignItems: 'center' }}>
          <Mascot mood="idle" size={64} />
          <Link className="btn plain" to="/">
            Back to the game
          </Link>
        </div>
      </div>
    </main>
  )
}

/** Every decimal, for "send everything": `formatToken` rounds to cents. */
function formatTokenExact(amount: bigint) {
  const whole = amount / 1_000_000n
  const rest = (amount % 1_000_000n).toString().padStart(6, '0').replace(/0+$/, '')
  return rest ? `${whole}.${rest}` : whole.toString()
}
