/**
 * Checks the wallet page's plumbing headlessly: mint test cUSDT, read the balance, send part of it
 * confidentially to a second wallet, and read both balances back.
 *
 *   CHAIN_ID=11155111 npx tsx scripts/wallet-check.ts
 */
import { generatePrivateKey } from 'viem/accounts'
import { node } from '@zama-fhe/sdk/node'
import { defaultRpc } from '../src/lib/chain.ts'
import { TrivaultClient } from '../src/lib/client.ts'
import { localFhe } from '../src/lib/fhe-local.ts'
import { zamaFhe } from '../src/lib/fhe-zama.ts'

const chainId = Number(process.env.CHAIN_ID ?? 31337)
const make = () =>
  new TrivaultClient({
    chainId,
    rpcUrl: process.env.RPC_URL || defaultRpc(chainId),
    bundlerUrl: process.env.BUNDLER_URL ?? 'http://127.0.0.1:8787/api/bundler',
    privateKey: generatePrivateKey(),
    fhe: chainId === 31337 ? localFhe : zamaFhe(node()),
  })
const USDT = 1_000_000n
const settle = () => (chainId === 31337 ? Promise.resolve() : new Promise((r) => setTimeout(r, 13_000)))

async function main() {
  const [a, b] = [make(), make()]
  await a.getTestTokens(50n * USDT)
  await settle()
  const start = await a.myBalance()
  console.log(`sender starts with ${start / USDT} cUSDT`)
  await a.sendTokens(b.address, 20n * USDT)
  await settle()
  const [left, got] = [await a.myBalance(), await b.myBalance()]
  console.log(`after sending 20: sender ${left / USDT}, receiver ${got / USDT}`)
  if (start !== 50n * USDT || left !== 30n * USDT || got !== 20n * USDT) throw new Error('balances are wrong')
  console.log('Wallet check passed.')
  process.exit(0)
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
