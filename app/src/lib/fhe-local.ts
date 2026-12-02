/**
 * FHE against a local Hardhat FHEVM node (development and end-to-end tests only, Node.js only).
 * The node mocks the coprocessor and the KMS; this talks to it through `@fhevm/mock-utils`.
 * Browsers reach it through the dev server: see `fhe-dev.ts` and `server/dev-fhe.ts`.
 */
import { JsonRpcProvider } from 'ethers'
import { MockFhevmInstance, contracts } from '@fhevm/mock-utils'
import { type Address, type Hex, bytesToHex } from 'viem'
import type { FheFactory, FheValue } from './fhe'

export type LocalPermit = { publicKey: string; privateKey: string; start: number; typedData: unknown }

export async function createLocalFhe(rpcUrl: string, chainId: number) {
  const provider = new JsonRpcProvider(rpcUrl, chainId, { staticNetwork: true, batchMaxCount: 1 })
  const meta = (await provider.send('fhevm_relayer_metadata', [])) as Record<string, `0x${string}`>
  const repo = await contracts.FhevmContractsRepository.create(provider, {
    aclContractAddress: meta.ACLAddress,
    kmsContractAddress: meta.KMSVerifierAddress,
  })
  const instance = await MockFhevmInstance.create(
    provider,
    provider,
    {
      verifyingContractAddressDecryption: repo.kmsVerifier.gatewayDecryptionAddress,
      verifyingContractAddressInputVerification: repo.inputVerifier.gatewayInputVerificationAddress,
      kmsContractAddress: meta.KMSVerifierAddress,
      inputVerifierContractAddress: meta.InputVerifierAddress,
      aclContractAddress: meta.ACLAddress,
      chainId,
      gatewayChainId: Number(meta.gatewayChainId),
    },
    {
      inputVerifierProperties: repo.inputVerifier.inputVerifierProperties,
      kmsVerifierProperties: repo.kmsVerifier.kmsVerifierProperties,
    },
  )
  const hex = (v: Uint8Array | string) => (typeof v === 'string' ? (v as Hex) : bytesToHex(v))

  return {
    async encrypt(contractAddress: Address, userAddress: Address, values: FheValue[]) {
      const input = instance.createEncryptedInput(contractAddress, userAddress)
      for (const v of values) v.type === 'euint8' ? input.add8(BigInt(v.value)) : input.add64(BigInt(v.value))
      const enc = await input.encrypt()
      return { handles: enc.handles.map(hex), inputProof: hex(enc.inputProof) }
    },
    /** Builds the EIP-712 permit the wallet must sign before a private decryption. */
    permit(contractAddress: Address): LocalPermit {
      const keypair = instance.generateKeypair()
      const start = Math.floor(Date.now() / 1000) - 60
      const eip712 = instance.createEIP712(keypair.publicKey, [contractAddress], start, 1)
      return {
        ...keypair,
        start,
        typedData: {
          domain: eip712.domain,
          types: { UserDecryptRequestVerification: eip712.types.UserDecryptRequestVerification },
          primaryType: 'UserDecryptRequestVerification',
          message: eip712.message,
        },
      }
    },
    async decryptPrivately(contractAddress: Address, userAddress: Address, handles: Hex[], permit: LocalPermit, signature: Hex) {
      const res = (await instance.userDecrypt(
        handles.map((handle) => ({ handle, contractAddress })),
        permit.privateKey,
        permit.publicKey,
        signature,
        [contractAddress],
        userAddress,
        permit.start,
        1,
      )) as Record<string, bigint | boolean>
      return handles.map((h) => BigInt(res[h]))
    },
    async decryptPublicly(handles: Hex[]) {
      const res = await instance.publicDecrypt(handles)
      return {
        values: handles.map((h) => BigInt((res.clearValues as Record<string, bigint | boolean>)[h])),
        cleartexts: res.abiEncodedClearValues as Hex,
        proof: res.decryptionProof as Hex,
      }
    },
  }
}

export const localFhe: FheFactory = async ({ chainId, rpcUrl, owner }) => {
  const local = await createLocalFhe(rpcUrl, chainId)
  return {
    encrypt: (contractAddress, values) => local.encrypt(contractAddress, owner.address, values),
    async decryptPrivately(contractAddress, handles) {
      const permit = local.permit(contractAddress)
      const signature = await owner.signTypedData(permit.typedData as Parameters<typeof owner.signTypedData>[0])
      return local.decryptPrivately(contractAddress, owner.address, handles, permit, signature)
    },
    decryptPublicly: (handles) => local.decryptPublicly(handles),
  }
}
