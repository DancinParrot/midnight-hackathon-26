import {
  useMemo,
  useState,
  type CSSProperties,
  type FormEvent,
} from 'react'

import {
  computePaymentCommitment,
  createInvoiceCommitment,
  deployConfidentialPayment,
} from '../lib/midnight'
import {
  describeError,
  invoiceToPrivateState,
  normalizeInvoice,
  randomBytes,
  toHex,
} from '../lib/encoding'
import { createQrDataUrl } from '../lib/qr'
import type {
  InvoiceData,
  InvoiceQrPayload,
  WalletSession,
} from '../types'
import type { DeploymentStage } from '../lib/midnight'

type Props = {
  session: WalletSession | null
  contractAddress: string
  onContractAddressChange(value: string): void
  onRequestConnect(): void
}

type CreatedInvoice = {
  payload: InvoiceQrPayload
  qrDataUrl: string
  txId: string
}

const dateInput = (offsetDays = 0): string => {
  const date = new Date()
  date.setDate(date.getDate() + offsetDays)
  return date.toISOString().slice(0, 10)
}

const emptyInvoice: InvoiceData = {
  invoiceNumber: `INV-${new Date().getFullYear()}-001`,
  merchant: '',
  customer: '',
  amount: '',
  currency: 'USD',
  issuedOn: dateInput(),
  dueOn: dateInput(14),
  description: '',
}

export function CreateInvoicePage({
  session,
  contractAddress,
  onContractAddressChange,
  onRequestConnect,
}: Props) {
  const [invoice, setInvoice] = useState<InvoiceData>(emptyInvoice)
  const [status, setStatus] = useState<'idle' | 'working' | 'ready'>('idle')
  const [deploymentStatus, setDeploymentStatus] = useState<
    'idle' | 'deploying' | 'deployed'
  >('idle')
  const [deploymentTxId, setDeploymentTxId] = useState<string | null>(null)
  const [deploymentStage, setDeploymentStage] = useState<DeploymentStage | null>(
    null,
  )
  const [deploymentError, setDeploymentError] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [created, setCreated] = useState<CreatedInvoice | null>(null)

  const completion = useMemo(() => {
    const values = [
      invoice.invoiceNumber,
      invoice.merchant,
      invoice.customer,
      invoice.amount,
      invoice.issuedOn,
      invoice.dueOn,
    ]
    return Math.round(
      (values.filter((value) => value.trim().length > 0).length / values.length) *
        100,
    )
  }, [invoice])

  const update = (field: keyof InvoiceData, value: string) => {
    setInvoice((current) => ({ ...current, [field]: value }))
    setCreated(null)
    setStatus('idle')
  }

  async function deployContract() {
    setDeploymentError(null)
    setDeploymentTxId(null)
    setDeploymentStage(null)
    if (session === null) {
      setDeploymentError(
        'Connect Lace or another Midnight wallet before deploying.',
      )
      return
    }

    setDeploymentStatus('deploying')
    try {
      const deployment = await deployConfidentialPayment(
        session,
        setDeploymentStage,
        (submitted) => {
          onContractAddressChange(submitted.contractAddress)
          setDeploymentTxId(submitted.txId)
        },
      )
      onContractAddressChange(deployment.contractAddress)
      setDeploymentTxId(deployment.txId)
      setDeploymentStatus('deployed')
    } catch (reason) {
      setDeploymentError(
        describeError(reason, 'Contract deployment failed without error details.'),
      )
      setDeploymentStatus('idle')
    }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setError(null)
    if (session === null) {
      setError('Connect a Midnight wallet before sealing the invoice.')
      return
    }
    if (!/^[0-9a-f]{64}$/i.test(contractAddress)) {
      setError('Enter the 64-character deployed contract address.')
      return
    }
    if (invoice.dueOn < invoice.issuedOn) {
      setError('Due date cannot be earlier than the issue date.')
      return
    }

    setStatus('working')
    try {
      const normalized = normalizeInvoice(invoice)
      const nonce = randomBytes()
      const receiptSecret = randomBytes()
      const privateState = await invoiceToPrivateState(
        normalized,
        nonce,
        receiptSecret,
      )
      const commitment = computePaymentCommitment(privateState)
      const payload: InvoiceQrPayload = {
        schema: 'midnight-invoice/v1',
        networkId: session.config.networkId,
        contractAddress,
        commitment: toHex(commitment),
        nonce: toHex(nonce),
        receiptSecret: toHex(receiptSecret),
        invoice: normalized,
      }

      const txId = await createInvoiceCommitment(
        session,
        contractAddress,
        privateState,
      )
      const qrDataUrl = await createQrDataUrl(JSON.stringify(payload))
      setCreated({ payload, qrDataUrl, txId })
      setStatus('ready')
    } catch (reason) {
      setError(
        reason instanceof Error ? reason.message : 'Invoice commitment failed.',
      )
      setStatus('idle')
    }
  }

  return (
    <div className="page create-page">
      <section className="page-intro reveal">
        <div>
          <span className="eyebrow">Create · Commit · Share</span>
          <h1>
            An invoice that proves itself,
            <em> quietly.</em>
          </h1>
        </div>
        <p>
          Seal the invoice into a private commitment. The QR carries the opening
          only to its holder; the Midnight ledger sees a 32-byte commitment.
        </p>
      </section>

      <div className="workflow-grid">
        <aside className="process-card reveal delay-1" aria-label="Process">
          <span className="eyebrow">Proof route</span>
          <ol>
            <li className="active">
              <span>01</span>
              <div>
                <strong>Compose</strong>
                <small>Invoice fields stay in this session</small>
              </div>
            </li>
            <li>
              <span>02</span>
              <div>
                <strong>Commit</strong>
                <small>Wallet proves the private preimage</small>
              </div>
            </li>
            <li>
              <span>03</span>
              <div>
                <strong>Share</strong>
                <small>Send the QR to the intended verifier</small>
              </div>
            </li>
          </ol>
          <div className="privacy-note">
            <span aria-hidden="true">⌁</span>
            <p>
              Merchant, customer, description, dates, currency, and amount are
              bound by the digest—not written on-chain.
            </p>
          </div>
        </aside>

        <form className="invoice-sheet reveal delay-2" onSubmit={submit}>
          <div className="sheet-heading">
            <div>
              <span className="document-kicker">Private invoice</span>
              <h2>Invoice details</h2>
            </div>
            <div
              className="completion-ring"
              style={{ '--value': completion } as CSSProperties}
            >
              <span>{completion}%</span>
            </div>
          </div>

          <label className="full-field contract-field">
            <span>Deployed contract address</span>
            <div className="contract-control">
              <input
                className="mono-input"
                value={contractAddress}
                onChange={(event) => {
                  onContractAddressChange(event.target.value)
                  setDeploymentStatus('idle')
                  setDeploymentTxId(null)
                  setDeploymentStage(null)
                  setDeploymentError(null)
                }}
                placeholder="64-character contract address"
                required
              />
              <button
                className="deploy-button"
                type="button"
                disabled={
                  session === null ||
                  deploymentStatus === 'deploying' ||
                  status === 'working'
                }
                onClick={deployContract}
              >
                {deploymentStatus === 'deploying'
                  ? deploymentStage === 'checking-wallet'
                    ? 'Checking DUST…'
                    : deploymentStage === 'preparing'
                    ? 'Preparing…'
                    : deploymentStage === 'proving'
                      ? 'Generating proof…'
                      : deploymentStage === 'authorizing'
                        ? 'Confirm in Lace…'
                        : deploymentStage === 'submitting'
                          ? 'Submitting…'
                          : deploymentStage === 'indexing'
                            ? 'Waiting for indexer…'
                            : 'Deploying…'
                  : 'Deploy new contract'}
              </button>
            </div>
            {deploymentStatus === 'deployed' && deploymentTxId !== null && (
              <small className="deployment-success" role="status">
                Deployed and selected · transaction {deploymentTxId}
              </small>
            )}
            {deploymentError !== null && (
              <small className="deployment-error" role="alert">
                {deploymentError}
              </small>
            )}
          </label>

          <div className="field-grid">
            <label>
              <span>Invoice number</span>
              <input
                value={invoice.invoiceNumber}
                onChange={(event) => update('invoiceNumber', event.target.value)}
                required
              />
            </label>
            <label>
              <span>Merchant</span>
              <input
                value={invoice.merchant}
                onChange={(event) => update('merchant', event.target.value)}
                placeholder="Northstar Studio"
                required
              />
            </label>
            <label className="full-field">
              <span>Bill to</span>
              <input
                value={invoice.customer}
                onChange={(event) => update('customer', event.target.value)}
                placeholder="Client or account name"
                required
              />
            </label>
            <label>
              <span>Issue date</span>
              <input
                type="date"
                value={invoice.issuedOn}
                onChange={(event) => update('issuedOn', event.target.value)}
                required
              />
            </label>
            <label>
              <span>Due date</span>
              <input
                type="date"
                value={invoice.dueOn}
                onChange={(event) => update('dueOn', event.target.value)}
                required
              />
            </label>
            <label className="amount-field">
              <span>Amount</span>
              <div>
                <select
                  aria-label="Currency"
                  value={invoice.currency}
                  onChange={(event) => update('currency', event.target.value)}
                >
                  <option>USD</option>
                  <option>EUR</option>
                  <option>GBP</option>
                  <option>JPY</option>
                  <option>ADA</option>
                </select>
                <input
                  inputMode="decimal"
                  value={invoice.amount}
                  onChange={(event) => update('amount', event.target.value)}
                  placeholder="0.00"
                  required
                />
              </div>
            </label>
            <label className="full-field">
              <span>Description</span>
              <textarea
                value={invoice.description}
                onChange={(event) => update('description', event.target.value)}
                placeholder="What is this invoice for?"
                rows={3}
              />
            </label>
          </div>

          {error !== null && <p className="form-error">{error}</p>}

          <div className="form-actions">
            <div>
              <small>Wallet action</small>
              <span>
                {session === null
                  ? 'Connect to create the ZK proof'
                  : `Ready on ${session.config.networkId}`}
              </span>
            </div>
            {session === null ? (
              <button className="primary-button" type="button" onClick={onRequestConnect}>
                Connect wallet <span>↗</span>
              </button>
            ) : (
              <button
                className="primary-button"
                type="submit"
                disabled={status === 'working'}
              >
                {status === 'working' ? 'Proving & indexing…' : 'Seal invoice'}
                <span>→</span>
              </button>
            )}
          </div>
        </form>
      </div>

      {created !== null && (
        <section className="qr-result" aria-live="polite">
          <div className="qr-frame">
            <img src={created.qrDataUrl} alt="Committed invoice QR code" />
            <span className="corner top-left" />
            <span className="corner top-right" />
            <span className="corner bottom-left" />
            <span className="corner bottom-right" />
          </div>
          <div className="qr-result-copy">
            <span className="success-stamp">Committed on Midnight</span>
            <h2>Invoice sealed. Pass the proof forward.</h2>
            <p>
              This QR is a private bearer document. It contains the invoice
              opening needed to generate a verification proof. Share it only
              with the intended verifier.
            </p>
            <dl className="proof-meta">
              <div>
                <dt>Commitment</dt>
                <dd>{created.payload.commitment}</dd>
              </div>
              <div>
                <dt>Transaction</dt>
                <dd>{created.txId}</dd>
              </div>
            </dl>
            <div className="result-actions">
              <a
                className="primary-button"
                href={created.qrDataUrl}
                download={`${created.payload.invoice.invoiceNumber}-proof.png`}
              >
                Download QR <span>↓</span>
              </a>
              <a className="secondary-button" href="#verify">
                Open verifier
              </a>
            </div>
          </div>
        </section>
      )}
    </div>
  )
}
