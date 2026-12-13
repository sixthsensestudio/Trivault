/**
 * Trivault server: serves the built app and runs the bundler that relays sponsored transactions.
 *
 *   RELAYER_PRIVATE_KEY  key that submits bundles (refunded by the EntryPoint from the paymaster deposit)
 *   RPC_URL              chain RPC, or several separated by commas (defaults to public Sepolia endpoints)
 *   CHAIN_ID             11155111 (default) or 31337
 *   PORT                 defaults to 8787
 */
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import express from 'express'
import type { Hex } from 'viem'
import { chainOf, defaultRpc, deploymentOf } from '../src/lib/chain.ts'
import { createBundler } from './bundler.ts'

const chainId = Number(process.env.CHAIN_ID ?? process.env.VITE_CHAIN_ID ?? 11155111)
const chain = chainOf(chainId)
const rpcUrl = process.env.RPC_URL || process.env.VITE_RPC_URL || defaultRpc(chainId)
const relayerKey = process.env.RELAYER_PRIVATE_KEY as Hex | undefined
const port = Number(process.env.PORT ?? 8787)

if (!relayerKey) {
  console.error('RELAYER_PRIVATE_KEY is not set. See the README.')
  process.exit(1)
}

const deployment = deploymentOf(chainId)
const bundler = createBundler({
  chain,
  rpcUrl,
  relayerKey,
  entryPoint: deployment.entryPoint,
  paymaster: deployment.paymaster,
  log: (line) => console.log(`[bundler] ${line}`),
})

const app = express()
app.use(express.json({ limit: '1mb' }))
// Cross-origin isolation lets the FHE WASM runtime use threads in the browser.
app.use((_req, res, next) => {
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin')
  res.setHeader('Cross-Origin-Embedder-Policy', 'credentialless')
  next()
})

// The app may be served from another origin (e.g. a static host) with VITE_BUNDLER_URL pointing here.
// ALLOWED_ORIGINS is a comma-separated list; unset means any origin may call the API.
const allowedOrigins = (process.env.ALLOWED_ORIGINS ?? '').split(',').map((o) => o.trim()).filter(Boolean)
app.use('/api', (req, res, next) => {
  const origin = req.headers.origin
  if (origin && (!allowedOrigins.length || allowedOrigins.includes(origin))) {
    res.setHeader('Access-Control-Allow-Origin', origin)
    res.setHeader('Vary', 'Origin')
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type')
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin')
  }
  if (req.method === 'OPTIONS') {
    res.sendStatus(204)
    return
  }
  next()
})

app.post('/api/bundler', async (req, res) => {
  // JSON-RPC quantities are hex strings. Receipts from some nodes carry extra numeric fields as bigints.
  const body = JSON.stringify(await bundler.rpc(req.body), (_key, value) => (typeof value === 'bigint' ? `0x${value.toString(16)}` : value))
  res.type('application/json').send(body)
})

if (chainId === 31337) {
  const { devFheRouter } = await import('./dev-fhe.ts')
  app.use('/api/dev-fhe', devFheRouter(rpcUrl, chainId))
}

app.get('/api/health', async (_req, res) => {
  try {
    const s = await bundler.status()
    res.json({
      ok: true,
      chainId,
      relayer: s.relayer,
      relayerBalance: s.relayerBalance.toString(),
      paymaster: s.paymaster,
      paymasterDeposit: s.paymasterDeposit.toString(),
      queued: s.queued,
    })
  } catch (error) {
    res.status(503).json({ ok: false, error: error instanceof Error ? error.message : String(error) })
  }
})

// The built single-page app (production). In development Vite serves it and proxies /api here.
const dist = path.join(path.dirname(fileURLToPath(import.meta.url)), '../dist')
app.use(express.static(dist))
app.get(/^(?!\/api\/).*/, (_req, res) => res.sendFile(path.join(dist, 'index.html')))

// A failed RPC call somewhere in the background must not take the game server down with it.
process.on('unhandledRejection', (reason) => {
  console.error(`[server] unhandled rejection: ${reason instanceof Error ? reason.message.split('\n')[0] : String(reason)}`)
})
process.on('uncaughtException', (error) => {
  console.error(`[server] uncaught exception: ${error.message.split('\n')[0]}`)
})

app.listen(port, () => {
  console.log(`Trivault server on :${port} (chain ${chainId}, relayer ${bundler.relayerAddress})`)
})
