/**
 * A minimal ERC-4337 bundler for EntryPoint v0.8, enough to run Trivault without any third-party
 * account-abstraction service. It speaks the standard bundler JSON-RPC methods, so the app can be pointed
 * at any other bundler by changing one URL.
 *
 * It accepts user operations, checks them by simulating `handleOps`, groups whatever arrived in the same
 * moment into one bundle, and submits it from a relayer key. The EntryPoint refunds the relayer from the
 * paymaster's deposit, so the relayer key only needs a small float of ETH.
 */
import {
  type Address,
  type Chain,
  type Hex,
  type Log,
  type PublicClient,
  type SignedAuthorization,
  type StateOverride,
  type TransactionReceipt,
  BaseError,
  HttpRequestError,
  TimeoutError,
  concat,
  createPublicClient,
  createWalletClient,
  decodeErrorResult,
  encodeFunctionData,
  hexToBigInt,
  numberToHex,
  parseEventLogs,
  size,
} from 'viem'
import {
  type UserOperation,
  entryPoint08Abi,
  getUserOperationHash,
  toPackedUserOperation,
} from 'viem/account-abstraction'
import { privateKeyToAccount } from 'viem/accounts'
import { rpcTransport } from '../src/lib/chain.ts'

type Op = UserOperation<'0.8'>

type Pending = { hash: Hex; op: Op; gas: bigint; receivedAt: number }

type Done = { hash: Hex; op: Op; receipt: TransactionReceipt }

export type BundlerOptions = {
  chain: Chain
  rpcUrl: string
  relayerKey: Hex
  entryPoint: Address
  /** Only sponsor operations paid by this paymaster. */
  paymaster: Address
  /** How long to wait for more operations before sending a bundle. */
  batchWindowMs?: number
  log?: (line: string) => void
}

class RpcError extends Error {
  code: number
  data?: unknown
  constructor(code: number, message: string, data?: unknown) {
    super(message)
    this.code = code
    this.data = data
  }
}

const MAX_BUNDLE_GAS = 14_000_000n // stay under the 16.7M per-transaction cap (EIP-7825)
const TX_GAS_CAP = 16_500_000n
const VERIFICATION_GAS = 150_000n
const DELEGATION_PREFIX = '0xef0100'

const big = (v: unknown): bigint => (v === undefined || v === null || v === '0x' ? 0n : hexToBigInt(v as Hex))

function parseOp(raw: Record<string, unknown>): Op {
  const auth = raw.eip7702Auth as Record<string, Hex> | undefined
  return {
    sender: raw.sender as Address,
    nonce: big(raw.nonce),
    factory: (raw.factory as Address | undefined) ?? undefined,
    factoryData: (raw.factoryData as Hex | undefined) ?? undefined,
    callData: raw.callData as Hex,
    callGasLimit: big(raw.callGasLimit),
    verificationGasLimit: big(raw.verificationGasLimit),
    preVerificationGas: big(raw.preVerificationGas),
    maxFeePerGas: big(raw.maxFeePerGas),
    maxPriorityFeePerGas: big(raw.maxPriorityFeePerGas),
    paymaster: (raw.paymaster as Address | undefined) ?? undefined,
    paymasterVerificationGasLimit: raw.paymaster ? big(raw.paymasterVerificationGasLimit) : undefined,
    paymasterPostOpGasLimit: raw.paymaster ? big(raw.paymasterPostOpGasLimit) : undefined,
    paymasterData: (raw.paymasterData as Hex | undefined) ?? undefined,
    signature: (raw.signature as Hex | undefined) ?? '0x',
    authorization: auth
      ? ({
          address: auth.address,
          chainId: Number(big(auth.chainId)),
          nonce: Number(big(auth.nonce)),
          r: auth.r,
          s: auth.s,
          yParity: Number(big(auth.yParity)),
        } as SignedAuthorization)
      : undefined,
  } as Op
}

/** Extracts a readable reason (and raw revert data) from a failed simulation. */
/** The chain of causes behind a viem error, for the server log. */
function describe(error: unknown): string {
  if (!(error instanceof BaseError)) return ''
  const parts: string[] = []
  error.walk((e) => {
    const x = e as { name?: string; status?: number; details?: string; body?: unknown }
    parts.push(`${x.name ?? 'Error'}${x.status ? ` ${x.status}` : ''}${x.details ? `: ${x.details.slice(0, 300)}` : ''}`)
    return false
  })
  return ` [${parts.join(' <- ')}]`
}

function isTransportError(error: unknown): boolean {
  if (!(error instanceof BaseError)) return false
  return !!error.walk((e) => e instanceof HttpRequestError || e instanceof TimeoutError)
}

function failure(error: unknown): { message: string; data?: Hex } {
  let data: Hex | undefined
  if (error instanceof BaseError) {
    const walked = error.walk((e) => typeof (e as { data?: unknown }).data === 'string') as { data?: Hex } | null
    data = walked?.data
    if (!data) {
      const walkedObj = error.walk((e) => typeof (e as { data?: { data?: unknown } }).data?.data === 'string') as {
        data?: { data?: Hex }
      } | null
      data = walkedObj?.data?.data
    }
  }
  if (data && data.length >= 10) {
    try {
      const decoded = decodeErrorResult({ abi: entryPoint08Abi, data })
      if (decoded.errorName === 'FailedOp') return { message: String(decoded.args[1]), data }
      if (decoded.errorName === 'FailedOpWithRevert') {
        return { message: `${decoded.args[1]} (revert data: ${decoded.args[2]})`, data: decoded.args[2] as Hex }
      }
      return { message: decoded.errorName, data }
    } catch {
      return { message: `execution reverted (revert data: ${data})`, data }
    }
  }
  const message = error instanceof Error ? error.message.split('\n')[0] : String(error)
  return { message }
}

export function createBundler(options: BundlerOptions) {
  const { chain, entryPoint, paymaster } = options
  const log = options.log ?? (() => undefined)
  const batchWindowMs = options.batchWindowMs ?? 400
  const relayer = privateKeyToAccount(options.relayerKey)
  // Simulating a bundle of FHE calls can take a node well past viem's default 10 seconds.
  const transport = rpcTransport(options.rpcUrl)
  const publicClient = createPublicClient({ chain, transport }) as PublicClient
  const walletClient = createWalletClient({ account: relayer, chain, transport })

  const queue: Pending[] = []
  const inFlight = new Set<string>() // senders with an operation in a bundle that is not mined yet
  const done = new Map<Hex, Done>()
  const failed = new Map<Hex, string>()
  let working = false
  let timer: ReturnType<typeof setTimeout> | undefined

  async function delegated(sender: Address): Promise<boolean> {
    const code = await publicClient.getCode({ address: sender })
    return !!code && code.toLowerCase().startsWith(DELEGATION_PREFIX)
  }

  /** For accounts that are about to be delegated in the same transaction, pretend they already are. */
  async function overridesFor(ops: Op[]): Promise<{ stateOverride: StateOverride; auths: SignedAuthorization[] }> {
    const stateOverride: StateOverride = []
    const auths: SignedAuthorization[] = []
    for (const op of ops) {
      if (!op.authorization || (await delegated(op.sender))) continue
      stateOverride.push({ address: op.sender, code: concat([DELEGATION_PREFIX, op.authorization.address]) })
      auths.push(op.authorization)
    }
    return { stateOverride, auths }
  }

  const handleOps = (ops: Op[]) =>
    encodeFunctionData({
      abi: entryPoint08Abi,
      functionName: 'handleOps',
      args: [ops.map((op) => toPackedUserOperation(op)), relayer.address],
    })

  /**
   * Gas a bundle must carry for one operation. The EntryPoint runs the call two frames deep and refuses
   * to start it ("AA95 out of gas") unless the full call gas limit is still available there, so the limit
   * is scaled by (64/63)^2 on top of the verification and overhead gas.
   */
  const gasOf = (op: Op) =>
    ((op.callGasLimit + (op.paymasterPostOpGasLimit ?? 0n) + 10_000n) * 4096n) / 3969n +
    op.verificationGasLimit +
    op.preVerificationGas +
    (op.paymasterVerificationGasLimit ?? 0n)

  /** Gas limit of the transaction that carries these operations. */
  const bundleGas = (ops: Op[]) => {
    const gas = ops.reduce((sum, op) => sum + gasOf(op), 0n) + 150_000n + BigInt(ops.filter((op) => op.authorization).length) * 30_000n
    return gas > TX_GAS_CAP ? TX_GAS_CAP : gas
  }

  /** Dry-runs the bundle exactly as it will be sent, gas limit included. */
  async function simulate(ops: Op[]) {
    const { stateOverride } = await overridesFor(ops)
    for (let attempt = 1; ; attempt++) {
      try {
        await publicClient.call({
          account: relayer.address,
          to: entryPoint,
          data: handleOps(ops),
          gas: bundleGas(ops),
          stateOverride: stateOverride.length ? stateOverride : undefined,
        })
        return
      } catch (error) {
        // A node hiccup (rate limit, timeout) says nothing about the operation: only a revert rejects it.
        if (attempt >= 4 || !isTransportError(error)) throw error
        log(`node error while simulating, retrying: ${(error as BaseError).shortMessage ?? error}`)
        await new Promise((r) => setTimeout(r, 1_500 * attempt))
      }
    }
  }

  /** Finds a workable gas limit with eth_call, for nodes whose eth_estimateGas takes no state override. */
  async function searchGas(request: { account: Address; to: Address; data: Hex }, stateOverride?: StateOverride) {
    let low = 21_000n
    let high = MAX_BUNDLE_GAS
    while (high - low > high / 20n) {
      const mid = (low + high) / 2n
      try {
        await publicClient.call({ ...request, gas: mid, stateOverride })
        high = mid
      } catch {
        low = mid
      }
    }
    return high
  }

  // ------------------------------------------------------------------ RPC methods

  async function estimate(raw: Record<string, unknown>) {
    const op = parseOp(raw)
    const needsOverride = !!op.authorization || !(await delegated(op.sender))
    const implementation = op.authorization?.address ?? (raw.implementation as Address | undefined)
    const stateOverride: StateOverride | undefined =
      needsOverride && implementation
        ? [{ address: op.sender, code: concat([DELEGATION_PREFIX, implementation]) }]
        : undefined
    const request = { account: entryPoint, to: op.sender, data: op.callData } as const
    let gas: bigint
    try {
      // Surfaces the revert reason first: a call that fails here would fail on-chain too.
      await publicClient.call({ ...request, gas: MAX_BUNDLE_GAS, stateOverride })
      try {
        // Bounded, because a node left to pick its own ceiling may try more than a transaction can carry.
        gas = await publicClient.estimateGas({ ...request, gas: MAX_BUNDLE_GAS, stateOverride })
      } catch {
        gas = await searchGas(request, stateOverride) // e.g. a node without state overrides in eth_estimateGas
      }
    } catch (error) {
      const { message, data } = failure(error)
      log(`cannot estimate operation from ${op.sender}: ${message}${describe(error)}`)
      throw new RpcError(-32521, `execution reverted: ${message}`, data)
    }
    // FHE calls forward most of their gas to the coprocessor contracts; keep generous headroom.
    const callGasLimit = (gas * 12n) / 10n + 60_000n
    const calldataGas = BigInt(size(op.callData)) * 16n
    return {
      preVerificationGas: numberToHex(60_000n + calldataGas + (op.authorization ? 30_000n : 0n)),
      verificationGasLimit: numberToHex(VERIFICATION_GAS),
      callGasLimit: numberToHex(callGasLimit),
      paymasterVerificationGasLimit: numberToHex(80_000n),
      paymasterPostOpGasLimit: numberToHex(0n),
    }
  }

  async function submit(raw: Record<string, unknown>, target: Address): Promise<Hex> {
    if (target.toLowerCase() !== entryPoint.toLowerCase()) throw new RpcError(-32602, 'unsupported entry point')
    const op = parseOp(raw)
    if (!op.paymaster || op.paymaster.toLowerCase() !== paymaster.toLowerCase()) {
      throw new RpcError(-32501, 'this bundler only relays operations sponsored by the Trivault paymaster')
    }
    const gas = gasOf(op)
    if (gas > MAX_BUNDLE_GAS) throw new RpcError(-32602, 'operation needs more gas than fits in a transaction')
    const block = await publicClient.getBlock()
    if (op.maxFeePerGas < (block.baseFeePerGas ?? 0n)) throw new RpcError(-32502, 'maxFeePerGas is below the base fee')

    try {
      await simulate([op])
    } catch (error) {
      const { message, data } = failure(error)
      log(`rejected operation from ${op.sender}: ${message}${describe(error)}`)
      throw new RpcError(-32500, message, data)
    }

    const hash = getUserOperationHash({
      chainId: chain.id,
      entryPointAddress: entryPoint,
      entryPointVersion: '0.8',
      userOperation: op,
    })
    queue.push({ hash, op, gas, receivedAt: Date.now() })
    schedule()
    return hash
  }

  function receiptOf(hash: Hex) {
    const entry = done.get(hash)
    if (!entry) return null
    const { op, receipt } = entry
    const events = parseEventLogs({ abi: entryPoint08Abi, logs: receipt.logs })
    const mine = (e: { args: unknown }) => {
      const a = e.args as { sender?: Address; nonce?: bigint }
      return a.sender?.toLowerCase() === op.sender.toLowerCase() && a.nonce === op.nonce
    }
    const event = events.find((e) => e.eventName === 'UserOperationEvent' && mine(e))
    if (!event || event.eventName !== 'UserOperationEvent') return null
    const revert = events.find((e) => e.eventName === 'UserOperationRevertReason' && mine(e))

    // The logs of one operation sit between its BeforeExecution / previous UserOperationEvent and its own event.
    const all = receipt.logs as Log[]
    const end = all.findIndex((l) => l.logIndex === event.logIndex)
    let start = end
    while (start > 0) {
      const prev = all[start - 1]
      const isEntryPointMarker =
        prev.address.toLowerCase() === entryPoint.toLowerCase() &&
        events.some(
          (e) => e.logIndex === prev.logIndex && (e.eventName === 'UserOperationEvent' || e.eventName === 'BeforeExecution'),
        )
      if (isEntryPointMarker) break
      start--
    }
    const hexLog = (l: Log) => ({
      ...l,
      blockNumber: numberToHex(l.blockNumber ?? 0n),
      logIndex: numberToHex(l.logIndex ?? 0),
      transactionIndex: numberToHex(l.transactionIndex ?? 0),
    })
    return {
      userOpHash: hash,
      entryPoint,
      sender: op.sender,
      nonce: numberToHex(op.nonce),
      paymaster: op.paymaster,
      actualGasCost: numberToHex(event.args.actualGasCost),
      actualGasUsed: numberToHex(event.args.actualGasUsed),
      success: event.args.success,
      reason: revert && revert.eventName === 'UserOperationRevertReason' ? revert.args.revertReason : undefined,
      logs: all.slice(start, end).map(hexLog),
      receipt: {
        transactionHash: receipt.transactionHash,
        transactionIndex: numberToHex(receipt.transactionIndex),
        blockHash: receipt.blockHash,
        blockNumber: numberToHex(receipt.blockNumber),
        from: receipt.from,
        to: receipt.to,
        cumulativeGasUsed: numberToHex(receipt.cumulativeGasUsed),
        gasUsed: numberToHex(receipt.gasUsed),
        effectiveGasPrice: numberToHex(receipt.effectiveGasPrice),
        contractAddress: receipt.contractAddress,
        logsBloom: receipt.logsBloom,
        status: receipt.status === 'success' ? '0x1' : '0x0',
        type: '0x4',
        logs: all.map(hexLog),
      },
    }
  }

  // --------------------------------------------------------------------- bundling

  function schedule() {
    if (timer || working) return
    timer = setTimeout(() => {
      timer = undefined
      void bundle()
    }, batchWindowMs)
  }

  /** Takes the operations that can go out now: one per sender, within the gas budget. */
  function take(): Pending[] {
    const batch: Pending[] = []
    const senders = new Set<string>()
    let gas = 0n
    for (let i = 0; i < queue.length; ) {
      const p = queue[i]
      const sender = p.op.sender.toLowerCase()
      if (!senders.has(sender) && !inFlight.has(sender) && gas + p.gas <= MAX_BUNDLE_GAS) {
        batch.push(p)
        senders.add(sender)
        gas += p.gas
        queue.splice(i, 1)
      } else i++
    }
    return batch
  }

  async function bundle() {
    if (working) return
    working = true
    try {
      let batch = take()
      // Drop any operation that no longer validates (another bundle may have changed state).
      while (batch.length) {
        try {
          await simulate(batch.map((p) => p.op))
          break
        } catch (error) {
          const { message, data } = failure(error)
          let index = 0
          try {
            const decoded = data && decodeErrorResult({ abi: entryPoint08Abi, data })
            if (decoded && (decoded.errorName === 'FailedOp' || decoded.errorName === 'FailedOpWithRevert')) {
              index = Number(decoded.args[0])
            }
          } catch {
            /* not a FailedOp: blame the first operation */
          }
          const [bad] = batch.splice(index, 1)
          failed.set(bad.hash, message)
          log(`dropped ${bad.hash}: ${message}`)
        }
      }
      if (!batch.length) return

      const ops = batch.map((p) => p.op)
      const { auths } = await overridesFor(ops)
      const maxFeePerGas = ops.reduce((min, op) => (op.maxFeePerGas < min ? op.maxFeePerGas : min), ops[0].maxFeePerGas)
      const tip = ops.reduce(
        (min, op) => (op.maxPriorityFeePerGas < min ? op.maxPriorityFeePerGas : min),
        ops[0].maxPriorityFeePerGas,
      )
      for (const op of ops) inFlight.add(op.sender.toLowerCase())
      if (process.env.BUNDLER_DEBUG) log(`auths ${JSON.stringify(auths)} raw ${JSON.stringify(ops.map((o) => o.authorization))}`)
      try {
        const txHash = await walletClient.sendTransaction({
          to: entryPoint,
          data: handleOps(ops),
          gas: bundleGas(ops),
          maxFeePerGas,
          maxPriorityFeePerGas: tip > maxFeePerGas ? maxFeePerGas : tip,
          ...(auths.length ? { authorizationList: auths } : {}),
        })
        log(`bundle ${txHash}: ${ops.length} operation(s)`)
        const receipt = await publicClient.waitForTransactionReceipt({ hash: txHash, timeout: 180_000 })
        if (receipt.status === 'success') {
          for (const p of batch) done.set(p.hash, { hash: p.hash, op: p.op, receipt })
        } else {
          // A reverted bundle includes nothing. Tell the wallets now instead of letting them wait.
          for (const p of batch) failed.set(p.hash, 'the bundle reverted on-chain, try again')
          log(`bundle ${txHash} reverted`)
        }
      } catch (error) {
        const { message } = failure(error)
        for (const p of batch) failed.set(p.hash, message)
        log(`bundle failed: ${message}${error instanceof BaseError ? ` | ${error.details ?? error.shortMessage}` : ''}`)
      } finally {
        for (const op of ops) inFlight.delete(op.sender.toLowerCase())
      }
    } finally {
      working = false
      if (queue.length) schedule()
      // keep memory bounded
      if (done.size > 2_000) for (const key of [...done.keys()].slice(0, 1_000)) done.delete(key)
    }
  }

  async function handle(method: string, params: unknown[]): Promise<unknown> {
    switch (method) {
      case 'eth_chainId':
        return numberToHex(chain.id)
      case 'eth_supportedEntryPoints':
        return [entryPoint]
      case 'eth_estimateUserOperationGas':
        return estimate(params[0] as Record<string, unknown>)
      case 'eth_sendUserOperation':
        return submit(params[0] as Record<string, unknown>, params[1] as Address)
      case 'eth_getUserOperationReceipt': {
        const hash = params[0] as Hex
        const reason = failed.get(hash)
        if (reason) throw new RpcError(-32500, `operation was dropped: ${reason}`)
        return receiptOf(hash)
      }
      case 'eth_getUserOperationByHash':
        return null
      default:
        throw new RpcError(-32601, `method ${method} is not supported`)
    }
  }

  /** Handles one JSON-RPC request object (or a batch) and returns the response payload. */
  async function rpc(body: unknown): Promise<unknown> {
    const one = async (req: { id?: unknown; method?: string; params?: unknown[] }) => {
      try {
        return { jsonrpc: '2.0', id: req.id ?? null, result: await handle(String(req.method), req.params ?? []) }
      } catch (error) {
        const e = error as RpcError
        return {
          jsonrpc: '2.0',
          id: req.id ?? null,
          error: { code: e.code ?? -32603, message: e.message ?? 'internal error', data: e.data },
        }
      }
    }
    return Array.isArray(body) ? Promise.all(body.map(one)) : one(body as Parameters<typeof one>[0])
  }

  async function status() {
    const [relayerBalance, deposit] = await Promise.all([
      publicClient.getBalance({ address: relayer.address }),
      publicClient.readContract({ address: entryPoint, abi: entryPoint08Abi, functionName: 'balanceOf', args: [paymaster] }),
    ])
    return { relayer: relayer.address, relayerBalance, paymaster, paymasterDeposit: deposit, queued: queue.length }
  }

  return { rpc, status, relayerAddress: relayer.address }
}
