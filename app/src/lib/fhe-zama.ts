import { type Hex, createWalletClient } from 'viem'
import { ZamaSDK } from '@zama-fhe/sdk'
import { sepolia as sepoliaFhe } from '@zama-fhe/sdk/chains'
import { createConfig } from '@zama-fhe/sdk/viem'
import { chainOf, firstRpc, rpcTransport } from './chain'
import type { FheBackend, FheFactory } from './fhe'

/**
 * FHE through the Zama SDK and the Zama relayer (Sepolia).
 * `relayer` is the transport: `web()` from `@zama-fhe/sdk/web` in a browser, `node()` from `@zama-fhe/sdk/node` in Node.
 *
 * The embedded wallet is a local key, so the EIP-712 permit that authorises private decryption is signed
 * silently: players never see a signature prompt.
 */
export function zamaFhe(relayer: unknown, runtime?: Record<string, unknown>): FheFactory {
  return ({ chainId, rpcUrl, owner, publicClient }): FheBackend => {
    const fheChain = { ...sepoliaFhe, network: firstRpc(rpcUrl) }
    const walletClient = createWalletClient({ account: owner, chain: chainOf(chainId), transport: rpcTransport(rpcUrl) })
    const sdk = new ZamaSDK(
      createConfig({
        chains: [fheChain],
        publicClient,
        walletClient,
        relayers: { [fheChain.id]: relayer },
        ...(runtime ? { runtime } : {}),
      } as unknown as Parameters<typeof createConfig>[0]),
    )
    return {
      async encrypt(contractAddress, values) {
        const res = await sdk.encrypt({ values, contractAddress, userAddress: owner.address })
        return { handles: res.encryptedValues as readonly Hex[], inputProof: res.inputProof }
      },
      async decryptPrivately(contractAddress, handles) {
        const res = (await sdk.decryption.decryptValues(
          handles.map((encryptedValue) => ({ encryptedValue, contractAddress })),
        )) as Record<Hex, bigint | boolean>
        return handles.map((h) => BigInt(res[h]))
      },
      async decryptPublicly(handles) {
        const res = await sdk.decryption.decryptPublicValues(handles)
        return {
          values: handles.map((h) => BigInt(res.clearValues[h] as bigint | boolean)),
          cleartexts: res.abiEncodedClearValues,
          proof: res.decryptionProof,
        }
      },
    }
  }
}
