import { type Address, type Chain, defineChain } from 'viem'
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
