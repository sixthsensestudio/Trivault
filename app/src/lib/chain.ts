import { type Address, type Chain, type Transport, defineChain, fallback, http } from 'viem'
import { sepolia } from 'viem/chains'
import { deployments } from './generated'

export type Deployment = {
  chainId: number
  trivault: Address
  vault: Address
  paymaster: Address
  cusdt: Address
  usdt: Address
  entryPoint: Address
  accountImplementation: Address
  startBlock: number
}

export const localhost = defineChain({
  id: 31337,
  name: 'Local Hardhat',
  nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
  rpcUrls: { default: { http: ['http://127.0.0.1:8545'] } },
})

export function chainOf(chainId: number): Chain {
  if (chainId === sepolia.id) return sepolia
  if (chainId === localhost.id) return localhost
  throw new Error(`Unsupported chain ${chainId}`)
}

/** Keyless public Sepolia endpoints. Any one of them rate-limits now and then, so they are used together. */
const SEPOLIA_RPCS = [
  'https://ethereum-sepolia-rpc.publicnode.com',
  'https://sepolia.gateway.tenderly.co',
  'https://rpc.sepolia.ethpandaops.io',
]

/** The RPC setting used when none is configured: one URL, or several separated by commas. */
export function defaultRpc(chainId: number): string {
  return chainId === sepolia.id ? SEPOLIA_RPCS.join(',') : chainOf(chainId).rpcUrls.default.http[0]
}

export const firstRpc = (rpc: string) => rpc.split(',')[0].trim()

/** Index of the block parameter in the state-reading RPC methods. */
const BLOCK_PARAM: Record<string, number> = {
  eth_call: 1,
  eth_estimateGas: 1,
  eth_getBalance: 1,
  eth_getCode: 1,
  eth_getTransactionCount: 1,
  eth_getStorageAt: 2,
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

/**
 * A transport over one or more comma-separated RPC URLs, failing over between them.
 *
 * Public endpoints are load-balanced, and a node that lags a block or two will happily answer "latest"
 * with old state: a round that looks open after everyone answered, a draw that is not there yet. So this
 * transport remembers the newest block it has seen and asks for state at that block instead of "latest".
 * A node that does not have the block yet says so, and the request is retried until one does.
 */
export function rpcTransport(rpc: string): Transport {
  const urls = rpc.split(',').map((u) => u.trim()).filter(Boolean)
  const transports = urls.map((url) => http(url, { timeout: 45_000, retryCount: urls.length > 1 ? 1 : 4, retryDelay: 400 }))
  const inner = transports.length === 1 ? transports[0] : fallback(transports, { retryCount: 4, retryDelay: 500 })
  // A local node is never behind itself: re-check its head on every read. Public nodes: every few seconds.
  const maxAge = urls.every((u) => /\/\/(127\.0\.0\.1|localhost)[:/]/.test(u)) ? 0 : 3_000
  let head = 0n
  let headAt = 0
  const saw = (block: unknown) => {
    if (typeof block !== 'string' || !block.startsWith('0x')) return
    const n = BigInt(block)
    if (n > head) head = n
  }

  return (config) => {
    const transport = inner(config)
    const send = transport.request as (args: { method: string; params?: unknown }, options?: unknown) => Promise<unknown>
    const refresh = async () => {
      if (Date.now() - headAt <= maxAge && head > 0n) return
      try {
        saw(await send({ method: 'eth_blockNumber' }))
        headAt = Date.now()
      } catch {
        /* keep the head we have */
      }
    }
    const request = async (args: { method: string; params?: unknown }, options?: unknown) => {
      const index = BLOCK_PARAM[args.method]
      let params = args.params
      let pinned = false
      if (index !== undefined && Array.isArray(params) && (params[index] === undefined || params[index] === 'latest')) {
        await refresh()
        if (head > 0n) {
          const next = [...params]
          while (next.length < index) next.push(undefined)
          next[index] = `0x${head.toString(16)}`
          params = next
          pinned = true
        }
      }
      for (let attempt = 1; ; attempt++) {
        try {
          const result = await send({ ...args, params }, options)
          if (args.method === 'eth_blockNumber') saw(result)
          // Receipts name a mined block. Block objects are skipped: a node may hand back its pending block.
          else if (args.method === 'eth_getTransactionReceipt' && result) saw((result as { blockNumber?: unknown }).blockNumber)
          return result
        } catch (error) {
          const text = `${(error as { details?: string }).details ?? ''} ${(error as Error).message ?? ''}`
          if (!pinned || attempt >= 10 || !/header not found|block not found|unknown block|invalid block tag|missing trie node/i.test(text)) throw error
          await sleep(500)
        }
      }
    }
    return { ...transport, request } as ReturnType<Transport>
  }
}

export function deploymentOf(chainId: number): Deployment {
  const d = (deployments as unknown as Record<string, Deployment>)[String(chainId)]
  if (!d) throw new Error(`Trivault is not deployed on chain ${chainId} yet. Run the deploy script first.`)
  return d
}

export function hasDeployment(chainId: number): boolean {
  return String(chainId) in deployments
}

/** cUSDT has 6 decimals. */
export const TOKEN_DECIMALS = 6
export const TOKEN_SYMBOL = 'cUSDT'
