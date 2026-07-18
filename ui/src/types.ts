import type {
  Configuration,
  ConnectedAPI,
  InitialAPI,
} from '@midnight-ntwrk/dapp-connector-api'

export type PageId = 'create' | 'verify'

export type InvoiceData = {
  invoiceNumber: string
  merchant: string
  customer: string
  amount: string
  currency: string
  issuedOn: string
  dueOn: string
  description: string
}

export type InvoiceQrPayload = {
  schema: 'midnight-invoice/v1'
  networkId: string
  contractAddress: string
  commitment: string
  nonce: string
  receiptSecret: string
  invoice: InvoiceData
}

export type InvoiceIntent = {
  merchantTarget: Uint8Array
  amount: bigint
  invoiceDigest: Uint8Array
}

export type InvoicePrivateState = {
  intent: InvoiceIntent
  nonce: Uint8Array
  receiptSecret: Uint8Array
}

export type WalletSession = {
  wallet: InitialAPI
  api: ConnectedAPI
  config: Configuration
  address: string
  providers: Record<string, unknown>
  privateStateProvider: {
    setContractAddress(address: string): void
    set(id: string, state: InvoicePrivateState): Promise<void>
    setSigningKey(address: string, key: unknown): Promise<void>
  }
}

export type WalletState = {
  status: 'checking' | 'ready' | 'connecting' | 'connected' | 'error'
  wallets: InitialAPI[]
  session: WalletSession | null
  message: string | null
}
