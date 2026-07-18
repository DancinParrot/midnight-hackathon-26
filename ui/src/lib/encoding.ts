import type {
  InvoiceData,
  InvoicePrivateState,
  InvoiceQrPayload,
} from '../types'

export const toHex = (bytes: Uint8Array): string =>
  Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')

export function fromHex(value: string): Uint8Array {
  const hex = value.startsWith('0x') ? value.slice(2) : value
  if (!/^[0-9a-f]+$/i.test(hex) || hex.length % 2 !== 0) {
    throw new Error('QR contains an invalid hexadecimal value.')
  }

  return Uint8Array.from(
    { length: hex.length / 2 },
    (_, index) => Number.parseInt(hex.slice(index * 2, index * 2 + 2), 16),
  )
}

export function randomBytes(length = 32): Uint8Array {
  return crypto.getRandomValues(new Uint8Array(length))
}

export function amountToAtomicUnits(amount: string): bigint {
  const normalized = amount.trim()
  if (!/^\d+(?:\.\d{1,2})?$/.test(normalized)) {
    throw new Error('Amount must be a positive number with up to two decimals.')
  }

  const [whole, fraction = ''] = normalized.split('.')
  const atomic = BigInt(whole) * 100n + BigInt(fraction.padEnd(2, '0'))
  if (atomic <= 0n) {
    throw new Error('Amount must be greater than zero.')
  }
  return atomic
}

export function normalizeInvoice(invoice: InvoiceData): InvoiceData {
  return {
    invoiceNumber: invoice.invoiceNumber.trim(),
    merchant: invoice.merchant.trim(),
    customer: invoice.customer.trim(),
    amount: invoice.amount.trim(),
    currency: invoice.currency.trim().toUpperCase(),
    issuedOn: invoice.issuedOn,
    dueOn: invoice.dueOn,
    description: invoice.description.trim(),
  }
}

function canonicalInvoice(invoice: InvoiceData): string {
  const normalized = normalizeInvoice(invoice)
  return JSON.stringify([
    'midnight-invoice/v1',
    normalized.invoiceNumber,
    normalized.merchant,
    normalized.customer,
    normalized.amount,
    normalized.currency,
    normalized.issuedOn,
    normalized.dueOn,
    normalized.description,
  ])
}

async function sha256(value: string): Promise<Uint8Array> {
  return new Uint8Array(
    await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value)),
  )
}

export async function invoiceToPrivateState(
  invoice: InvoiceData,
  nonce: Uint8Array,
  receiptSecret: Uint8Array,
): Promise<InvoicePrivateState> {
  const normalized = normalizeInvoice(invoice)
  return {
    intent: {
      merchantTarget: await sha256(
        `midnight-invoice:merchant:v1|${normalized.merchant}`,
      ),
      amount: amountToAtomicUnits(normalized.amount),
      invoiceDigest: await sha256(canonicalInvoice(normalized)),
    },
    nonce,
    receiptSecret,
  }
}

export async function qrPayloadToPrivateState(
  payload: InvoiceQrPayload,
): Promise<InvoicePrivateState> {
  return invoiceToPrivateState(
    payload.invoice,
    fromHex(payload.nonce),
    fromHex(payload.receiptSecret),
  )
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null

export function describeError(reason: unknown, fallback: string): string {
  if (reason instanceof Error && reason.message.trim()) return reason.message
  if (typeof reason === 'string' && reason.trim()) return reason
  if (isRecord(reason)) {
    for (const key of ['message', 'error', 'reason', 'details'] as const) {
      const value = reason[key]
      if (typeof value === 'string' && value.trim()) return value
      if (isRecord(value) && typeof value.message === 'string' && value.message.trim()) {
        return value.message
      }
    }
  }
  return fallback
}

export function parseInvoiceQrPayload(raw: string): InvoiceQrPayload {
  let value: unknown
  try {
    value = JSON.parse(raw)
  } catch {
    throw new Error('This image does not contain a valid invoice QR payload.')
  }

  if (!isRecord(value) || value.schema !== 'midnight-invoice/v1') {
    throw new Error('Unsupported invoice QR format.')
  }
  if (!isRecord(value.invoice)) {
    throw new Error('The QR payload is missing invoice metadata.')
  }
  const invoice = value.invoice

  const requiredEnvelope = [
    'networkId',
    'contractAddress',
    'commitment',
    'nonce',
    'receiptSecret',
  ] as const
  const requiredInvoice = [
    'invoiceNumber',
    'merchant',
    'customer',
    'amount',
    'currency',
    'issuedOn',
    'dueOn',
    'description',
  ] as const

  if (requiredEnvelope.some((key) => typeof value[key] !== 'string')) {
    throw new Error('The QR payload is incomplete.')
  }
  if (requiredInvoice.some((key) => typeof invoice[key] !== 'string')) {
    throw new Error('The QR invoice metadata is incomplete.')
  }

  const payload = value as InvoiceQrPayload
  if (
    fromHex(payload.commitment).length !== 32 ||
    fromHex(payload.nonce).length !== 32 ||
    fromHex(payload.receiptSecret).length !== 32
  ) {
    throw new Error('The QR cryptographic fields must be 32 bytes.')
  }
  amountToAtomicUnits(payload.invoice.amount)
  return payload
}
