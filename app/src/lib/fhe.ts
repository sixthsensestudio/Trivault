import type { Address, Hex, PublicClient } from 'viem'
import type { PrivateKeyAccount } from 'viem/accounts'

export type FheValue = { type: 'euint8' | 'euint64'; value: bigint }

/** The three FHE operations Trivault needs from a client. */
export interface FheBackend {
  /** Encrypts inputs bound to one contract and one sender. */
  encrypt(contractAddress: Address, values: FheValue[]): Promise<{ handles: readonly Hex[]; inputProof: Hex }>
  /** Decrypts values the wallet was granted access to. */
  decryptPrivately(contractAddress: Address, handles: Hex[]): Promise<bigint[]>
  /** Fetches KMS-signed cleartexts of publicly decryptable values, with the proof contracts verify. */
  decryptPublicly(handles: Hex[]): Promise<{ values: bigint[]; cleartexts: Hex; proof: Hex }>
}

export type FheContext = { chainId: number; rpcUrl: string; owner: PrivateKeyAccount; publicClient: PublicClient }

export type FheFactory = (context: FheContext) => FheBackend | Promise<FheBackend>
