import type { Hex } from 'viem'
import { generatePrivateKey } from 'viem/accounts'
import type { HostBank } from '../lib/bank'
import { defaultRpc, hasDeployment } from '../lib/chain'
import { TrivaultClient } from '../lib/client'
import type { FheFactory } from '../lib/fhe'

export const CHAIN_ID = Number(import.meta.env.VITE_CHAIN_ID ?? 11155111)
export const IS_LOCAL = CHAIN_ID === 31337
const RPC_URL: string = import.meta.env.VITE_RPC_URL || defaultRpc(CHAIN_ID)
const BUNDLER_URL: string = import.meta.env.VITE_BUNDLER_URL ?? `${location.origin}/api/bundler`

/** Seconds kept clear before a round's deadline so an answer still lands in a block in time. */
export const ANSWER_MARGIN = IS_LOCAL ? 1 : 20
/**
 * Seconds added on-chain to the host's thinking time. A round's clock starts when the question is
 * opened, but players only see it once that block has reached them, and their answer needs a block to
 * land. The grace covers both, so the number the host types is all thinking time.
 */
export const ROUND_GRACE = IS_LOCAL ? 4 : 40
/** Seconds players get to think, given a round's on-chain duration. */
export const thinkingTime = (roundDuration: number) => Math.max(5, roundDuration - ROUND_GRACE)
export const POLL_MS = IS_LOCAL ? 1500 : 4000
export const DEPLOYED = hasDeployment(CHAIN_ID)

const key = (name: string) => `trivault:${CHAIN_ID}:${name}`

export const store = {
  get<T>(name: string): T | null {
    try {
      const raw = localStorage.getItem(key(name))
      return raw ? (JSON.parse(raw) as T) : null
    } catch {
      return null
    }
  },
  set(name: string, value: unknown) {
    localStorage.setItem(key(name), JSON.stringify(value))
  },
}

/** The embedded wallet: a key generated on this device the first time the app opens. */
function walletKey(): Hex {
  let k = store.get<Hex>('wallet')
  if (!k) {
    k = generatePrivateKey()
    store.set('wallet', k)
  }
  return k
}

export const wallet = {
  /** The private key of this device's wallet. Shown only when the player asks to back it up. */
  key: () => walletKey(),
  /** Replaces this device's wallet. The app must reload afterwards. */
  replace: (k: Hex) => store.set('wallet', k),
}

const fhe: FheFactory = async (context) => {
  if (IS_LOCAL) return (await import('../lib/fhe-dev')).devFhe(context)
  const [{ zamaFhe }, { web }] = await Promise.all([import('../lib/fhe-zama'), import('@zama-fhe/sdk/web')])
  return zamaFhe(web())(context)
}

let instance: TrivaultClient | undefined

export function client(): TrivaultClient {
  instance ??= new TrivaultClient({ chainId: CHAIN_ID, rpcUrl: RPC_URL, bundlerUrl: BUNDLER_URL, privateKey: walletKey(), fhe })
  return instance
}

// ---- things only this device knows ----

export const hostBank = {
  get: (gameId: bigint) => store.get<HostBank>(`bank:${gameId}`),
  set: (gameId: bigint, bank: HostBank) => store.set(`bank:${gameId}`, bank),
}

export type MyGame = { id: string; pin: number; name: string; role: 'host' | 'player' }

export const myGames = {
  list: () => store.get<MyGame[]>('games') ?? [],
  add(game: MyGame) {
    const rest = myGames.list().filter((g) => !(g.id === game.id && g.role === game.role))
    store.set('games', [game, ...rest].slice(0, 12))
  },
}

/** The option (not the position) a player picked in each round, kept so the app can say "you got it". */
export const picks = {
  get: (gameId: bigint) => store.get<Record<number, number>>(`picks:${gameId}`) ?? {},
  set(gameId: bigint, round: number, option: number) {
    store.set(`picks:${gameId}`, { ...picks.get(gameId), [round]: option })
  },
}

export const seedCache = {
  get(gameId: bigint): bigint | null {
    const v = store.get<string>(`seed:${gameId}`)
    return v ? BigInt(v) : null
  },
  set: (gameId: bigint, seed: bigint) => store.set(`seed:${gameId}`, seed.toString()),
}

export const formatToken = (amount: bigint) => {
  const whole = amount / 1_000_000n
  const cents = (amount % 1_000_000n) / 10_000n
  return cents ? `${whole}.${cents.toString().padStart(2, '0')}` : whole.toString()
}
