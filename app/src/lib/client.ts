import {
  type Address,
  type Hex,
  type PublicClient,
  createPublicClient,
  decodeErrorResult,
  encodeAbiParameters,
  encodeFunctionData,
  http,
  parseEventLogs,
} from 'viem'
import { type BundlerClient, type SmartAccount, createBundlerClient, toSimple7702SmartAccount } from 'viem/account-abstraction'
import { type PrivateKeyAccount, privateKeyToAccount } from 'viem/accounts'
import { type HostBank, type Question, commitOf, encodeContent, randomSecret, saltOf } from './bank'
import { type Deployment, chainOf, deploymentOf, rpcTransport } from './chain'
import type { FheBackend, FheFactory, FheValue } from './fhe'
import { cusdtAbi, paymasterAbi, trivaultAbi, usdtAbi, vaultAbi } from './generated'

export const Phase = { None: 0, Lobby: 1, Ready: 2, Open: 3, Reveal: 4, Finished: 5, Cancelled: 6 } as const
export const Leaderboard = { EveryRound: 0, FinalOnly: 1 } as const
export const TieBreak = { SplitPrize: 0, FastestAnswers: 1 } as const

export type GameConfig = {
  name: string
  rounds: number
  roundDuration: number
  leaderboard: number
  tieBreak: number
  prizeBps: number[]
}

export type Game = {
  id: bigint
  host: Address
  pin: number
  phase: number
  leaderboard: number
  tieBreak: number
  rounds: number
  round: number
  question: number
  answer: number
  answers: number
  answerRevealed: boolean
  finalPending: boolean
  settled: boolean
  roundDuration: number
  openedAt: number
  deadline: number
  lastActivity: number
  scoresRound: number
  bankSize: number
  name: string
  content: Hex
  prizeBps: number[]
  draw: Hex
}

export type PlayerInfo = { account: Address; nickname: string; answered: boolean; totalTime: number; score: number }
export type Winner = { player: Address; place: number; numerator: bigint; denominator: bigint; prize: Hex }
export type Call = { to: Address; data: Hex }

export type ClientOptions = {
  chainId: number
  rpcUrl: string
  bundlerUrl: string
  privateKey: Hex
  /** How to encrypt and decrypt: `zamaFhe(...)` on Sepolia, `localFhe` on a local Hardhat node. */
  fhe: FheFactory
}

const MIN_TIP = 10_000_000n // 0.01 gwei
const MAX_TIP = 200_000_000n // 0.2 gwei
const ZERO_HANDLE = ('0x' + '00'.repeat(32)) as Hex
const ERROR_ABI = [...trivaultAbi, ...vaultAbi, ...cusdtAbi, ...paymasterAbi]

const FRIENDLY: Record<string, string> = {
  WrongPhase: 'The game has already moved on. Refreshing.',
  OnlyHost: 'Only the host can do that.',
  HostCannotPlay: 'The host cannot join their own game.',
  AlreadyJoined: 'You are already in this game.',
  GameFull: 'This game is full.',
  BadNickname: 'Pick a nickname between 1 and 20 characters.',
  NoPlayers: 'Wait for at least one player to join.',
  NotAPlayer: 'You are not in this game.',
  AlreadyAnswered: 'Your answer is already locked in.',
  RoundOver: 'Time is up for this round.',
  RoundStillOpen: 'The round is still open.',
  BadConfig: 'That game setup is not valid.',
  NotFundable: 'Prizes can only be locked while the game is in the lobby.',
  NotStalled: 'The host is still active.',
  CostTooHigh: 'Network fees are unusually high right now. Try again in a minute.',
  AA31: 'The game sponsor is out of test ETH, so transactions cannot be paid for right now.',
}

/** Turns a revert payload into something a player can read. */
export function explain(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error)
  const data = /0x[0-9a-fA-F]{8,}/.exec((error as { revertData?: string })?.revertData ?? '')?.[0] ?? findRevertData(error)
  if (data) {
    try {
      const decoded = decodeErrorResult({ abi: ERROR_ABI, data: data as Hex })
      return FRIENDLY[decoded.errorName] ?? `Rejected by the contract: ${decoded.errorName}`
    } catch {
      /* fall through */
    }
  }
  for (const name of Object.keys(FRIENDLY)) if (text.includes(name)) return FRIENDLY[name]
  if (/timed out|timeout/i.test(text)) return 'That took too long. Check your connection and try again.'
  const first = text.split('\n')[0]
  return first.length > 160 ? first.slice(0, 160) + '…' : first
}

function findRevertData(error: unknown): string | undefined {
  let e = error as { data?: unknown; cause?: unknown; details?: string } | undefined
  for (let i = 0; e && i < 6; i++) {
    if (typeof e.data === 'string' && e.data.startsWith('0x') && e.data.length >= 10) return e.data
    const inDetails = /revert data: (0x[0-9a-fA-F]+)/.exec(e.details ?? '')?.[1]
    if (inDetails) return inDetails
    e = e.cause as typeof e
  }
  return undefined
}

async function retry<T>(fn: () => Promise<T>, attempts: number, delayMs: number): Promise<T> {
  let last: unknown
  for (let i = 0; i < attempts; i++) {
    try {
      return await fn()
    } catch (e) {
      last = e
      await new Promise((r) => setTimeout(r, delayMs))
    }
  }
  throw last
}

/**
 * Everything a host or player does, from one embedded wallet.
 *
 * The wallet is a plain key held on the device. EIP-7702 turns its address into a smart account, so every
 * transaction is an ERC-4337 user operation paid for by the Trivault paymaster: nobody needs ETH.
 * Because the address is still the key's own address, FHE permissions and decryption signatures just work.
 */
export class TrivaultClient {
  readonly chainId: number
  readonly deployment: Deployment
  readonly owner: PrivateKeyAccount
  readonly publicClient: PublicClient
  private readonly options: ClientOptions
  private readonly bundler: BundlerClient
  private account: Promise<SmartAccount> | undefined
  private backend: Promise<FheBackend> | undefined
  private queue: Promise<unknown> = Promise.resolve()

  constructor(options: ClientOptions) {
    this.options = options
    this.chainId = options.chainId
    this.deployment = deploymentOf(options.chainId)
    this.owner = privateKeyToAccount(options.privateKey)
    const chain = chainOf(options.chainId)
    this.publicClient = createPublicClient({ chain, transport: rpcTransport(options.rpcUrl), pollingInterval: 2_000 }) as PublicClient
    this.bundler = createBundlerClient({
      client: this.publicClient,
      transport: http(options.bundlerUrl, { timeout: 60_000 }),
      pollingInterval: 1_500,
      userOperation: { estimateFeesPerGas: () => this.fees() },
    }) as BundlerClient
  }

  get address(): Address {
    return this.owner.address
  }

  // ------------------------------------------------------------ sponsored transactions

  private smartAccount(): Promise<SmartAccount> {
    this.account ??= toSimple7702SmartAccount({
      client: this.publicClient,
      owner: this.owner,
      implementation: this.deployment.accountImplementation,
    }) as Promise<SmartAccount>
    return this.account
  }

  /**
   * The fee a wallet offers. The sponsor pays it, so the tip is kept inside a narrow band instead of
   * following whatever the node suggests: a spike would drain the sponsor or hit its per-operation cap.
   */
  private async fees() {
    const [block, suggested] = await Promise.all([
      this.publicClient.getBlock(),
      this.publicClient.estimateMaxPriorityFeePerGas().catch(() => MIN_TIP),
    ])
    const tip = suggested < MIN_TIP ? MIN_TIP : suggested > MAX_TIP ? MAX_TIP : suggested
    return { maxFeePerGas: (block.baseFeePerGas ?? 0n) * 2n + tip, maxPriorityFeePerGas: tip }
  }

  /** Sends calls as one sponsored user operation and waits for it to be mined. */
  send(calls: Call[]) {
    const run = async () => {
      const account = await this.smartAccount()
      // First transaction of a wallet: sign the EIP-7702 delegation that makes it a smart account.
      const authorization = (await account.isDeployed())
        ? undefined
        : await this.owner.signAuthorization({
            address: this.deployment.accountImplementation,
            chainId: this.chainId,
            nonce: await this.publicClient.getTransactionCount({ address: this.address }),
          })
      const hash = await this.bundler.sendUserOperation({
        account,
        calls,
        authorization,
        paymaster: this.deployment.paymaster,
        paymasterData: '0x',
        paymasterVerificationGasLimit: 80_000n,
        paymasterPostOpGasLimit: 0n,
      })
      const receipt = await this.bundler.waitForUserOperationReceipt({ hash, timeout: 180_000 })
      if (!receipt.success) {
        const failure = new Error('The transaction was rejected.') as Error & { revertData?: string }
        failure.revertData = receipt.reason
        throw failure
      }
      await this.caughtUp(receipt.receipt.blockNumber)
      return receipt
    }
    const result = this.queue.then(run, run)
    this.queue = result.catch(() => undefined)
    return result
  }

  /**
   * Public RPCs are load-balanced, and a node can lag a block behind the one that confirmed a transaction.
   * Waits until this client's RPC has reached that block, so the next read sees what was just written.
   */
  private async caughtUp(block: bigint) {
    for (let i = 0, seen = 0; i < 20 && seen < 2; i++) {
      const head = await this.publicClient.getBlockNumber({ cacheTime: 0 }).catch(() => 0n)
      seen = head >= block ? seen + 1 : 0
      if (seen < 2) await new Promise((r) => setTimeout(r, 700))
    }
  }

  /** Re-reads until the value another transaction just wrote shows up (see `caughtUp`). */
  private async awaited<T>(read: () => Promise<T>, ready: (value: T) => boolean): Promise<T> {
    let value = await read()
    for (let i = 0; i < 10 && !ready(value); i++) {
      await new Promise((r) => setTimeout(r, 2_000))
      value = await read()
    }
    return value
  }

  private game(functionName: string, args: readonly unknown[]): Call {
    return {
      to: this.deployment.trivault,
      data: encodeFunctionData({ abi: trivaultAbi, functionName, args } as Parameters<typeof encodeFunctionData>[0]),
    }
  }

  // ------------------------------------------------------------------------------- FHE

  private fhe(): Promise<FheBackend> {
    this.backend ??= Promise.resolve(
      this.options.fhe({
        chainId: this.chainId,
        rpcUrl: this.options.rpcUrl,
        owner: this.owner,
        publicClient: this.publicClient,
      }),
    )
    return this.backend
  }

  /** Warms up the FHE runtime so the first answer is not slowed down by key downloads. */
  async warmUp() {
    try {
      await this.encrypt(this.deployment.trivault, [{ type: 'euint8', value: 0n }])
    } catch {
      /* best effort */
    }
  }

  private async encrypt(contractAddress: Address, values: FheValue[]) {
    return (await this.fhe()).encrypt(contractAddress, values)
  }

  /** Decrypts values this wallet has been granted access to. Nobody else can. */
  async decryptPrivately(contractAddress: Address, handles: Hex[]): Promise<bigint[]> {
    const live = handles.filter((h) => h !== ZERO_HANDLE)
    const fhe = await this.fhe()
    // Right after a transaction the relayer may not have indexed the new permission yet: retry briefly.
    const values = live.length ? await retry(() => fhe.decryptPrivately(contractAddress, live), 8, 3_000) : []
    return handles.map((h) => (h === ZERO_HANDLE ? 0n : values[live.indexOf(h)]))
  }

  /** Fetches the KMS-signed cleartexts of values the contract made publicly decryptable. */
  async decryptPublicly(handles: Hex[]) {
    const fhe = await this.fhe()
    return retry(() => fhe.decryptPublicly(handles), 20, 3_000)
  }

  // ----------------------------------------------------------------------------- reads

  private read<T>(functionName: string, args: readonly unknown[]): Promise<T> {
    return this.publicClient.readContract({
      address: this.deployment.trivault,
      abi: trivaultAbi,
      functionName,
      args,
    } as Parameters<PublicClient['readContract']>[0]) as Promise<T>
  }

  async gameOfPin(pin: number): Promise<bigint> {
    return this.read<bigint>('gameOfPin', [pin])
  }

  async getGame(id: bigint): Promise<Game> {
    const v = await this.read<Omit<Game, 'id' | 'prizeBps'> & { prizeBps: readonly number[] }>('getGame', [id])
    return {
      ...v,
      id,
      openedAt: Number(v.openedAt),
      deadline: Number(v.deadline),
      lastActivity: Number(v.lastActivity),
      prizeBps: [...v.prizeBps],
    }
  }

  async getPlayers(id: bigint): Promise<PlayerInfo[]> {
    return [...(await this.read<readonly PlayerInfo[]>('getPlayers', [id]))]
  }

  async getWinners(id: bigint): Promise<Winner[]> {
    return [...(await this.read<readonly Winner[]>('getWinners', [id]))]
  }

  async playerState(id: bigint, account: Address = this.address) {
    const [joined, answered, seed, score] = await this.read<readonly [boolean, boolean, Hex, Hex]>('playerState', [id, account])
    return { joined, answered, seed, score }
  }

  /** Seconds on the chain's clock: round deadlines are judged against this, not the device clock. */
  async chainTime(): Promise<number> {
    return Number((await this.publicClient.getBlock()).timestamp)
  }

  async vaultInfo(id: bigint) {
    const vault = { address: this.deployment.vault, abi: vaultAbi } as const
    const [funded, disclosed, pool] = await Promise.all([
      this.publicClient.readContract({ ...vault, functionName: 'isFunded', args: [id] }),
      this.publicClient.readContract({ ...vault, functionName: 'isDisclosed', args: [id] }),
      this.publicClient.readContract({ ...vault, functionName: 'poolOf', args: [id] }),
    ])
    return { funded, disclosed, pool: pool as Hex }
  }

  async paymasterBalance(): Promise<bigint> {
    return this.publicClient.readContract({ address: this.deployment.paymaster, abi: paymasterAbi, functionName: 'balance' })
  }

  // ------------------------------------------------------------------------------ host

  /** Creates a game: commits to the question texts and loads the encrypted answer key. */
  async createGame(config: GameConfig, questions: Question[]): Promise<{ gameId: bigint; pin: number; bank: HostBank }> {
    const bank: HostBank = { secret: randomSecret(), questions }
    const commits = questions.map((q, i) => commitOf(q, saltOf(bank.secret, i)))
    const key = await this.encrypt(
      this.deployment.trivault,
      questions.map((q) => ({ type: 'euint8' as const, value: BigInt(q.answer) })),
    )
    const receipt = await this.send([this.game('createGame', [config, commits, key.handles, key.inputProof])])
    const [created] = parseEventLogs({ abi: trivaultAbi, eventName: 'GameCreated', logs: receipt.logs })
    if (!created) throw new Error('The game was created but its PIN could not be read. Check your games list.')
    return { gameId: created.args.gameId, pin: created.args.pin, bank }
  }

  /** Mints test USDT and wraps it into confidential cUSDT, in one sponsored operation. */
  async getTestTokens(amount: bigint) {
    const { usdt, cusdt } = this.deployment
    return this.send([
      { to: usdt, data: encodeFunctionData({ abi: usdtAbi, functionName: 'mint', args: [this.address, amount] }) },
      { to: usdt, data: encodeFunctionData({ abi: usdtAbi, functionName: 'approve', args: [cusdt, amount] }) },
      { to: cusdt, data: encodeFunctionData({ abi: cusdtAbi, functionName: 'wrap', args: [this.address, amount] }) },
    ])
  }

  /** Locks an encrypted amount of cUSDT in the vault as the game's prize pool. */
  async fundGame(id: bigint, amount: bigint, options: { mintFirst?: boolean; disclose?: boolean } = {}) {
    const { usdt, cusdt, vault } = this.deployment
    const enc = await this.encrypt(cusdt, [{ type: 'euint64', value: amount }])
    const calls: Call[] = []
    if (options.mintFirst) {
      calls.push(
        { to: usdt, data: encodeFunctionData({ abi: usdtAbi, functionName: 'mint', args: [this.address, amount] }) },
        { to: usdt, data: encodeFunctionData({ abi: usdtAbi, functionName: 'approve', args: [cusdt, amount] }) },
        { to: cusdt, data: encodeFunctionData({ abi: cusdtAbi, functionName: 'wrap', args: [this.address, amount] }) },
      )
    }
    calls.push({
      to: cusdt,
      data: encodeFunctionData({
        abi: cusdtAbi,
        functionName: 'confidentialTransferAndCall',
        args: [vault, enc.handles[0], enc.inputProof, encodeAbiParameters([{ type: 'uint256' }], [id])],
      }),
    })
    if (options.disclose) {
      calls.push({ to: vault, data: encodeFunctionData({ abi: vaultAbi, functionName: 'disclosePool', args: [id] }) })
    }
    return this.send(calls)
  }

  startGame(id: bigint) {
    return this.send([this.game('startGame', [id])])
  }

  /** Decrypts the on-chain draw, works out which question it picked, and opens the round with it. */
  async openRound(id: bigint, bank: HostBank) {
    const [game, unused] = await this.awaited(
      () => Promise.all([this.getGame(id), this.read<readonly number[]>('unusedQuestions', [id])]),
      ([g]) => g.phase === Phase.Ready && g.draw !== ZERO_HANDLE,
    )
    const draw = await this.decryptPublicly([game.draw])
    const question = unused[Number(draw.values[0] % BigInt(unused.length))]
    const q = bank.questions[question]
    if (!q) throw new Error('This device does not hold the question bank for this game.')
    await this.send([
      this.game('openRound', [id, Number(draw.values[0]), draw.proof, encodeContent(q), saltOf(bank.secret, question)]),
    ])
    return question
  }

  closeRound(id: bigint) {
    return this.send([this.game('closeRound', [id])])
  }

  endEarly(id: bigint) {
    return this.send([this.game('endEarly', [id])])
  }

  cancelGame(id: bigint) {
    return this.send([this.game('cancelGame', [id])])
  }

  // -------------------------------------------------------------------------- everyone

  /** Posts the KMS-signed results of a closed round. Anyone may: the contract checks the proof. */
  async publishResults(id: bigint) {
    const handles = [...(await this.awaited(() => this.read<readonly Hex[]>('pendingReveal', [id]), (h) => h.length > 0))]
    const res = await this.decryptPublicly(handles)
    return this.send([this.game('publishResults', [id, res.cleartexts, res.proof])])
  }

  processPayouts(id: bigint) {
    return this.send([this.game('processPayouts', [id])])
  }

  // ---------------------------------------------------------------------------- player

  joinGame(id: bigint, nickname: string) {
    return this.send([this.game('joinGame', [id, nickname])])
  }

  /** The player's private shuffle seed. One decryption covers the whole game. */
  async mySeed(id: bigint): Promise<bigint> {
    const { seed } = await this.awaited(() => this.playerState(id), (p) => p.seed !== ZERO_HANDLE)
    return (await this.decryptPrivately(this.deployment.trivault, [seed]))[0]
  }

  async myScore(id: bigint): Promise<bigint> {
    const { score } = await this.playerState(id)
    return (await this.decryptPrivately(this.deployment.trivault, [score]))[0]
  }

  /** Encrypts the tapped position and submits it. */
  async submitAnswer(id: bigint, position: number) {
    const enc = await this.encrypt(this.deployment.trivault, [{ type: 'euint8', value: BigInt(position) }])
    return this.send([this.game('submitAnswer', [id, enc.handles[0], enc.inputProof])])
  }

  /** This wallet's confidential cUSDT balance. */
  async myBalance(): Promise<bigint> {
    const handle = await this.publicClient.readContract({
      address: this.deployment.cusdt,
      abi: cusdtAbi,
      functionName: 'confidentialBalanceOf',
      args: [this.address],
    })
    return (await this.decryptPrivately(this.deployment.cusdt, [handle as Hex]))[0]
  }

  /** Decrypts a prize paid to this wallet. */
  async myPrize(handle: Hex): Promise<bigint> {
    return (await this.decryptPrivately(this.deployment.vault, [handle]))[0]
  }

  /** The prize pool, if the host disclosed it (public) or this wallet is the host (private). */
  async poolSize(id: bigint, asHost: boolean): Promise<bigint | null> {
    const info = await this.vaultInfo(id)
    if (!info.funded) return null
    if (info.disclosed) return (await this.decryptPublicly([info.pool])).values[0]
    if (asHost) return (await this.decryptPrivately(this.deployment.vault, [info.pool]))[0]
    return null
  }
}
