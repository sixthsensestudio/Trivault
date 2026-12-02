/** Local development only: exposes the Hardhat node's mock FHE to the browser. Mounted only on chain 31337. */
import { Router } from 'express'
import { type LocalPermit, createLocalFhe } from '../src/lib/fhe-local.ts'

export function devFheRouter(rpcUrl: string, chainId: number) {
  const router = Router()
  const fhe = createLocalFhe(rpcUrl, chainId)
  const permits = new Map<string, LocalPermit>()
  const plain = (v: unknown) => JSON.parse(JSON.stringify(v, (_k, x) => (typeof x === 'bigint' ? x.toString() : x)))
  const route = (path: string, fn: (body: any) => Promise<unknown>) =>
    router.post(path, async (req, res) => {
      try {
        res.json(plain(await fn(req.body)))
      } catch (error) {
        res.status(500).json({ error: error instanceof Error ? error.message : String(error) })
      }
    })

  route('/encrypt', async (b) => (await fhe).encrypt(b.contractAddress, b.userAddress, b.values))
  route('/permit', async (b) => {
    const permit = (await fhe).permit(b.contractAddress)
    const id = crypto.randomUUID()
    permits.set(id, permit)
    return { id, typedData: permit.typedData }
  })
  route('/decrypt', async (b) => {
    const permit = permits.get(b.id)
    if (!permit) throw new Error('unknown permit')
    permits.delete(b.id)
    return { values: await (await fhe).decryptPrivately(b.contractAddress, b.userAddress, b.handles, permit, b.signature) }
  })
  route('/public-decrypt', async (b) => (await fhe).decryptPublicly(b.handles))
  return router
}
