/**
 * Browser side of local development: the mock FHE tooling only runs in Node, so the dev server does the
 * mock encryption and decryption (see `server/dev-fhe.ts`). The wallet still signs its own decryption permit.
 * Never used on Sepolia.
 */
import type { Hex } from 'viem'
import type { FheFactory } from './fhe'

async function post<T>(path: string, body: unknown): Promise<T> {
  const res = await fetch(`/api/dev-fhe/${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body, (_k, v) => (typeof v === 'bigint' ? v.toString() : v)),
  })
  const json = await res.json()
  if (!res.ok) throw new Error(json.error ?? 'Local FHE request failed')
  return json as T
}

export const devFhe: FheFactory = ({ owner }) => ({
  encrypt: (contractAddress, values) => post('encrypt', { contractAddress, userAddress: owner.address, values }),
  async decryptPrivately(contractAddress, handles) {
    const { id, typedData } = await post<{ id: string; typedData: unknown }>('permit', { contractAddress })
    const signature = await owner.signTypedData(typedData as Parameters<typeof owner.signTypedData>[0])
    const { values } = await post<{ values: string[] }>('decrypt', { id, contractAddress, userAddress: owner.address, handles, signature })
    return values.map(BigInt)
  },
  async decryptPublicly(handles) {
    const res = await post<{ values: string[]; cleartexts: Hex; proof: Hex }>('public-decrypt', { handles })
    return { ...res, values: res.values.map(BigInt) }
  },
})
