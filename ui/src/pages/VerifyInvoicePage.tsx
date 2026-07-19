import { useRef, useState, type ChangeEvent, type DragEvent } from 'react'

import {
  computePaymentCommitment,
  verifyInvoiceProof,
} from '../lib/midnight'
import {
  parseInvoiceQrPayload,
  qrPayloadToPrivateState,
  toHex,
} from '../lib/encoding'
import { readQrFile } from '../lib/qr'
import type { InvoiceQrPayload, WalletSession } from '../types'

type Props = {
  session: WalletSession | null
  onRequestConnect(): void
}

export function VerifyInvoicePage({ session, onRequestConnect }: Props) {
  const inputRef = useRef<HTMLInputElement>(null)
  const [payload, setPayload] = useState<InvoiceQrPayload | null>(null)
  const [imageUrl, setImageUrl] = useState<string | null>(null)
  const [status, setStatus] = useState<
    'idle' | 'reading' | 'ready' | 'verifying' | 'verified'
  >('idle')
  const [error, setError] = useState<string | null>(null)
  const [txId, setTxId] = useState<string | null>(null)

  async function acceptFile(file: File) {
    setError(null)
    setPayload(null)
    setTxId(null)
    setStatus('reading')
    if (imageUrl !== null) URL.revokeObjectURL(imageUrl)
    const nextImageUrl = URL.createObjectURL(file)
    setImageUrl(nextImageUrl)

    try {
      const raw = await readQrFile(file)
      const nextPayload = parseInvoiceQrPayload(raw)
      const privateState = await qrPayloadToPrivateState(nextPayload)
      const computed = toHex(computePaymentCommitment(privateState))
      if (computed !== nextPayload.commitment.toLowerCase()) {
        throw new Error(
          'Commitment mismatch: the invoice metadata or QR proof material was altered.',
        )
      }
      setPayload(nextPayload)
      setStatus('ready')
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'QR reading failed.')
      setStatus('idle')
    }
  }

  function onFileChange(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0]
    if (file !== undefined) void acceptFile(file)
  }

  function onDrop(event: DragEvent<HTMLDivElement>) {
    event.preventDefault()
    const file = event.dataTransfer.files[0]
    if (file !== undefined) void acceptFile(file)
  }

  async function verify() {
    if (payload === null) return
    if (session === null) {
      setError('Connect a Midnight wallet to generate the verification proof.')
      return
    }
    if (session.config.networkId !== payload.networkId) {
      setError(
        `This proof targets ${payload.networkId}; your wallet is connected to ${session.config.networkId}.`,
      )
      return
    }

    setStatus('verifying')
    setError(null)
    try {
      const privateState = await qrPayloadToPrivateState(payload)
      const transactionId = await verifyInvoiceProof(
        session,
        payload.contractAddress,
        privateState,
      )
      setTxId(transactionId)
      setStatus('verified')
    } catch (reason) {
      setError(
        reason instanceof Error ? reason.message : 'Invoice proof was rejected.',
      )
      setStatus('ready')
    }
  }

  return (
    <div className="page verify-page">
      <section className="page-intro verify-intro reveal">
        <div>
          <span className="eyebrow">Upload · Prove · Confirm</span>
          <h1>
            Trust the math,
            <em> not the screenshot.</em>
          </h1>
        </div>
        <p>
          Upload the invoice QR. The app rebuilds its commitment locally, then
          Midnight verifies the private opening against the on-chain record.
        </p>
      </section>

      <div className={`verify-workspace ${payload !== null ? 'has-payload' : ''}`}>
        <section className="upload-panel reveal delay-1">
          <div
            className={`drop-zone ${status === 'reading' ? 'reading' : ''}`}
            onDragOver={(event) => event.preventDefault()}
            onDrop={onDrop}
          >
            <input
              ref={inputRef}
              type="file"
              accept="image/png,image/jpeg,image/webp"
              onChange={onFileChange}
            />
            {imageUrl === null ? (
              <>
                <div className="scan-glyph" aria-hidden="true">
                  <span />
                  <span />
                  <span />
                  <span />
                  <i />
                </div>
                <span className="eyebrow">Invoice proof image</span>
                <h2>Drop the QR here</h2>
                <p>PNG, JPG, or WebP · up to 8 MB</p>
              </>
            ) : (
              <div className="upload-preview">
                <img src={imageUrl} alt="Uploaded invoice QR" />
                {status === 'reading' && <span>Reading proof…</span>}
              </div>
            )}
            <button
              className="secondary-button"
              type="button"
              onClick={() => inputRef.current?.click()}
            >
              {imageUrl === null ? 'Choose QR image' : 'Choose another'}
            </button>
          </div>
          <div className="upload-safety">
            <span aria-hidden="true">◉</span>
            <p>
              Decoding happens locally in your browser. Invoice fields are sent
              to the proof circuit as private witnesses, never transaction args.
            </p>
          </div>
        </section>

        <section className="proof-panel reveal delay-2">
          {payload === null ? (
            <div className="proof-placeholder">
              <span>02</span>
              <h2>Proof details will appear here</h2>
              <p>
                The commitment is checked locally before any wallet or network
                action is requested.
              </p>
              <div className="placeholder-lines">
                <i />
                <i />
                <i />
              </div>
            </div>
          ) : (
            <div className="invoice-proof-card">
              <div className="proof-card-heading">
                <div>
                  <span className="document-kicker">Decoded invoice</span>
                  <h2>{payload.invoice.invoiceNumber}</h2>
                </div>
                <span className="local-check">Local commitment matches</span>
              </div>

              <dl className="invoice-facts">
                <div>
                  <dt>Merchant</dt>
                  <dd>{payload.invoice.merchant}</dd>
                </div>
                <div>
                  <dt>Bill to</dt>
                  <dd>{payload.invoice.customer}</dd>
                </div>
                <div>
                  <dt>Amount</dt>
                  <dd className="fact-amount">
                    {payload.invoice.currency} {payload.invoice.amount}
                  </dd>
                </div>
                <div>
                  <dt>Due</dt>
                  <dd>{payload.invoice.dueOn}</dd>
                </div>
                <div className="wide-fact">
                  <dt>Description</dt>
                  <dd>{payload.invoice.description || '—'}</dd>
                </div>
              </dl>

              <div className="commitment-strip">
                <span>Commitment</span>
                <code>{payload.commitment}</code>
              </div>

              {error !== null && <p className="form-error">{error}</p>}

              {status === 'verified' ? (
                <div className="verified-result">
                  <span className="verified-seal" aria-hidden="true">
                    ✓
                  </span>
                  <div>
                    <span className="success-stamp">Proof accepted</span>
                    <h3>Invoice confirmed on Midnight</h3>
                    <p>
                      Merchant, amount, and the complete invoice digest matched
                      the committed private opening.
                    </p>
                    {txId !== null && <code>{txId}</code>}
                  </div>
                </div>
              ) : session === null ? (
                <button
                  className="primary-button wide-button"
                  type="button"
                  onClick={onRequestConnect}
                >
                  Connect wallet to verify <span>↗</span>
                </button>
              ) : (
                <button
                  className="primary-button wide-button"
                  type="button"
                  disabled={status === 'verifying'}
                  onClick={verify}
                >
                  {status === 'verifying'
                    ? 'Generating ZK proof…'
                    : 'Verify against contract'}
                  <span>→</span>
                </button>
              )}
            </div>
          )}
        </section>
      </div>

      {error !== null && payload === null && (
        <p className="standalone-error" role="alert">
          {error}
        </p>
      )}
    </div>
  )
}
