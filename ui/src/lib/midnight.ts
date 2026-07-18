import { CompiledContract } from '@midnight-ntwrk/compact-js'
import {
  ContractState,
  type ChargedState,
} from '@midnight-ntwrk/compact-runtime'
import type {
  InitialAPI,
  ProvingProvider,
} from '@midnight-ntwrk/dapp-connector-api'
import {
  CostModel,
  LedgerParameters,
  Transaction,
  ZswapChainState,
} from '@midnight-ntwrk/ledger-v8'
import {
  createUnprovenCallTx,
  submitTxAsync,
} from '@midnight-ntwrk/midnight-js-contracts'
import { FetchZkConfigProvider } from '@midnight-ntwrk/midnight-js-fetch-zk-config-provider'
import { indexerPublicDataProvider } from '@midnight-ntwrk/midnight-js-indexer-public-data-provider'
import { setNetworkId } from '@midnight-ntwrk/midnight-js-network-id'

import {
  Contract,
  ledger,
  pureCircuits,
  type Witnesses,
} from '../../../contracts/managed/confidential-payment/contract/index.js'
import type {
  InvoicePrivateState,
  WalletSession,
} from '../types'
import { fromHex, toHex } from './encoding'

export const PRIVATE_STATE_ID = 'confidentialInvoiceState'
export const DEFAULT_NETWORK =
  import.meta.env.VITE_MIDNIGHT_NETWORK?.trim() || 'preview'

const witnesses: Witnesses<InvoicePrivateState> = {
  paymentIntent: (context) => [context.privateState, context.privateState.intent],
  paymentNonce: (context) => [context.privateState, context.privateState.nonce],
  receiptSecret: (context) => [
    context.privateState,
    context.privateState.receiptSecret,
  ],
}

const compiledContract = CompiledContract.make(
  'ConfidentialPayment',
  Contract,
).pipe(
  CompiledContract.withWitnesses(witnesses),
  CompiledContract.withCompiledFileAssets('/contract/confidential-payment'),
)

type SerializableTransaction = {
  serialize(): Uint8Array
}

type ProveableTransaction = {
  prove(provider: ProvingProvider, costModel: CostModel): Promise<unknown>
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null

export function listWallets(): InitialAPI[] {
  return window.midnight ? Object.values(window.midnight) : []
}

export function createPrivateStateProvider() {
  let scope: string | null = null
  const privateStates = new Map<string, InvoicePrivateState>()
  const signingKeys = new Map<string, unknown>()
  const scopedKey = (id: string): string => {
    if (scope === null) {
      throw new Error('Contract address must be set before private-state access.')
    }
    return `${scope}:${id}`
  }

  return {
    setContractAddress(address: string) {
      scope = address
    },
    async set(id: string, state: InvoicePrivateState) {
      privateStates.set(scopedKey(id), state)
    },
    async get(id: string) {
      return privateStates.get(scopedKey(id)) ?? null
    },
    async remove(id: string) {
      privateStates.delete(scopedKey(id))
    },
    async clear() {
      privateStates.clear()
    },
    async setSigningKey(address: string, key: unknown) {
      signingKeys.set(address, key)
    },
    async getSigningKey(address: string) {
      return signingKeys.get(address) ?? null
    },
    async removeSigningKey(address: string) {
      signingKeys.delete(address)
    },
    async clearSigningKeys() {
      signingKeys.clear()
    },
  }
}

function createPatchedPublicDataProvider(
  queryUrl: string,
  subscriptionUrl: string,
) {
  const base = indexerPublicDataProvider(
    queryUrl,
    subscriptionUrl,
    // The provider types this parameter as the Node `ws` constructor even
    // though its runtime API only requires the browser WebSocket constructor.
    window.WebSocket as unknown as NonNullable<
      Parameters<typeof indexerPublicDataProvider>[2]
    >,
  )

  async function queryLatest(address: string) {
    const response = await fetch(queryUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        query: `
          query LatestContractState($address: HexEncoded!) {
            contractAction(address: $address) {
              state
              zswapState
              transaction { block { ledgerParameters } }
            }
          }
        `,
        variables: { address },
      }),
    })
    if (!response.ok) {
      throw new Error(`Indexer request failed with HTTP ${response.status}.`)
    }

    const payload: unknown = await response.json()
    if (!isRecord(payload)) {
      throw new Error('Indexer returned an invalid response.')
    }
    if (Array.isArray(payload.errors) && payload.errors.length > 0) {
      const messages = payload.errors.map((error) =>
        isRecord(error) && typeof error.message === 'string'
          ? error.message
          : 'Unknown indexer error',
      )
      throw new Error(messages.join('; '))
    }
    if (!isRecord(payload.data) || !isRecord(payload.data.contractAction)) {
      return null
    }
    return payload.data.contractAction
  }

  const queryContractState: typeof base.queryContractState = async (
    contractAddress,
    config,
  ) => {
    if (config !== undefined) {
      return base.queryContractState(contractAddress, config)
    }
    const action = await queryLatest(contractAddress)
    return action !== null && typeof action.state === 'string'
      ? ContractState.deserialize(fromHex(action.state))
      : null
  }

  const queryZSwapAndContractState: typeof base.queryZSwapAndContractState = async (
    contractAddress,
    config,
  ) => {
    if (config !== undefined) {
      return base.queryZSwapAndContractState(contractAddress, config)
    }
    const action = await queryLatest(contractAddress)
    if (
      action === null ||
      typeof action.state !== 'string' ||
      typeof action.zswapState !== 'string'
    ) {
      return null
    }

    const block = isRecord(action.transaction) && isRecord(action.transaction.block)
      ? action.transaction.block
      : null
    const parameters =
      block !== null && typeof block.ledgerParameters === 'string'
        ? LedgerParameters.deserialize(fromHex(block.ledgerParameters))
        : LedgerParameters.initialParameters()

    return [
      ZswapChainState.deserialize(fromHex(action.zswapState)),
      ContractState.deserialize(fromHex(action.state)),
      parameters,
    ]
  }

  return {
    ...base,
    queryContractState,
    queryZSwapAndContractState,
  }
}

export async function connectWallet(
  wallet: InitialAPI,
  networkId = DEFAULT_NETWORK,
): Promise<WalletSession> {
  const api = await wallet.connect(networkId)
  // Lace currently omits this optional capability even though the connector
  // package declares it as part of every connected wallet API.
  if (typeof api.hintUsage === 'function') {
    await api.hintUsage([
      'getConfiguration',
      'getShieldedAddresses',
      'getUnshieldedAddress',
      'getProvingProvider',
      'balanceUnsealedTransaction',
      'submitTransaction',
    ])
  }

  const [config, shielded, unshielded] = await Promise.all([
    api.getConfiguration(),
    api.getShieldedAddresses(),
    api.getUnshieldedAddress(),
  ])
  setNetworkId(config.networkId)

  const zkConfigProvider = new FetchZkConfigProvider(
    new URL('/contract/confidential-payment', window.location.origin).toString(),
    window.fetch.bind(window),
  )
  const provingProvider = await api.getProvingProvider(zkConfigProvider)
  const privateStateProvider = createPrivateStateProvider()
  const publicDataProvider = createPatchedPublicDataProvider(
    config.indexerUri,
    config.indexerWsUri,
  )
  const proofProvider = {
    async proveTx(unprovenTx: ProveableTransaction) {
      return unprovenTx.prove(provingProvider, CostModel.initialCostModel())
    },
  }
  const walletProvider = {
    getCoinPublicKey: () => shielded.shieldedCoinPublicKey,
    getEncryptionPublicKey: () => shielded.shieldedEncryptionPublicKey,
    async balanceTx(tx: SerializableTransaction) {
      const balanced = await api.balanceUnsealedTransaction(toHex(tx.serialize()))
      if (!balanced.tx) {
        throw new Error('Wallet did not return a balanced transaction.')
      }
      return Transaction.deserialize(
        'signature',
        'proof',
        'binding',
        fromHex(balanced.tx),
      )
    },
  }
  const midnightProvider = {
    async submitTx(tx: SerializableTransaction) {
      const serialized = toHex(tx.serialize())
      await api.submitTransaction(serialized)
      return serialized.slice(0, 64)
    },
  }
  const providers = {
    privateStateProvider,
    publicDataProvider,
    zkConfigProvider,
    proofProvider,
    walletProvider,
    midnightProvider,
  }

  return {
    wallet,
    api,
    config,
    address: unshielded.unshieldedAddress,
    providers,
    privateStateProvider,
  }
}

export function computePaymentCommitment(
  privateState: InvoicePrivateState,
): Uint8Array {
  return pureCircuits.computePaymentCommitment(
    privateState.intent,
    privateState.nonce,
  )
}

async function readLedger(session: WalletSession, contractAddress: string) {
  const provider = session.providers.publicDataProvider as {
    queryContractState(address: string): Promise<{ data: ChargedState } | null>
  }
  const state = await provider.queryContractState(contractAddress)
  return state === null ? null : ledger(state.data)
}

async function waitFor(
  check: () => Promise<boolean>,
  message: string,
  attempts = 40,
) {
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    if (await check()) return
    await new Promise((resolve) => window.setTimeout(resolve, 1_500))
  }
  throw new Error(message)
}

async function callCircuit(
  session: WalletSession,
  contractAddress: string,
  privateState: InvoicePrivateState,
  circuitId: 'createPaymentCommitment' | 'verifyPaymentProof',
) {
  session.privateStateProvider.setContractAddress(contractAddress)
  await session.privateStateProvider.set(PRIVATE_STATE_ID, privateState)

  // Midnight.js's generated contract generics are narrower than the runtime
  // shape. Keep the compatibility cast isolated to this SDK boundary.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const providers = session.providers as any
  const callData = await createUnprovenCallTx(providers, {
    compiledContract,
    contractAddress,
    privateStateId: PRIVATE_STATE_ID,
    circuitId,
    args: [],
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
  } as any)
  return submitTxAsync(providers, {
    unprovenTx: callData.private.unprovenTx,
    circuitId,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
  } as any)
}

export async function createInvoiceCommitment(
  session: WalletSession,
  contractAddress: string,
  privateState: InvoicePrivateState,
): Promise<string> {
  const commitment = computePaymentCommitment(privateState)
  const txId = await callCircuit(
    session,
    contractAddress,
    privateState,
    'createPaymentCommitment',
  )
  await waitFor(
    async () =>
      (await readLedger(session, contractAddress))?.paymentCommitments.member(
        commitment,
      ) ?? false,
    'Commitment transaction was submitted but was not indexed in time.',
  )
  return txId
}

export async function verifyInvoiceProof(
  session: WalletSession,
  contractAddress: string,
  privateState: InvoicePrivateState,
): Promise<string> {
  const before =
    (await readLedger(session, contractAddress))?.verificationRecords.size() ?? 0n
  const txId = await callCircuit(
    session,
    contractAddress,
    privateState,
    'verifyPaymentProof',
  )
  await waitFor(
    async () =>
      ((await readLedger(session, contractAddress))?.verificationRecords.size() ??
        0n) > before,
    'Verification proof was submitted but was not indexed in time.',
  )
  return txId
}
