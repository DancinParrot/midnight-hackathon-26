import { useCallback, useEffect, useState } from 'react'
import '@midnight-ntwrk/dapp-connector-api'

import './App.css'
import { CreateInvoicePage } from './pages/CreateInvoicePage'
import { VerifyInvoicePage } from './pages/VerifyInvoicePage'
import {
  connectWallet,
  DEFAULT_NETWORK,
  listWallets,
} from './lib/midnight'
import type { PageId, WalletState } from './types'

const pageFromHash = (): PageId =>
  window.location.hash === '#verify' ? 'verify' : 'create'

function App() {
  const [page, setPage] = useState<PageId>(pageFromHash)
  const [selectedWallet, setSelectedWallet] = useState(0)
  const [walletState, setWalletState] = useState<WalletState>({
    status: 'checking',
    wallets: [],
    session: null,
    message: null,
  })
  const [contractAddress, setContractAddressState] = useState(
    () =>
      window.localStorage.getItem('veil-invoice:contract-address') ||
      import.meta.env.VITE_CONTRACT_ADDRESS?.trim() ||
      '',
  )

  useEffect(() => {
    const onHashChange = () => setPage(pageFromHash())
    window.addEventListener('hashchange', onHashChange)
    if (window.location.hash !== '#verify') {
      window.history.replaceState(null, '', '#create')
    }
    return () => window.removeEventListener('hashchange', onHashChange)
  }, [])

  useEffect(() => {
    const startedAt = Date.now()
    const detect = () => {
      const wallets = listWallets()
      if (wallets.length > 0) {
        setWalletState((current) => ({
          ...current,
          status: current.session === null ? 'ready' : current.status,
          wallets,
          message: null,
        }))
        return true
      }
      if (Date.now() - startedAt > 6_000) {
        setWalletState((current) => ({
          ...current,
          status: 'error',
          message: 'No Midnight wallet extension detected.',
        }))
        return true
      }
      return false
    }

    if (detect()) return
    const timer = window.setInterval(() => {
      if (detect()) window.clearInterval(timer)
    }, 250)
    return () => window.clearInterval(timer)
  }, [])

  const connect = useCallback(async () => {
    const wallet = walletState.wallets[selectedWallet]
    if (wallet === undefined) {
      setWalletState((current) => ({
        ...current,
        status: 'error',
        message: 'Choose an injected Midnight wallet first.',
      }))
      return
    }

    setWalletState((current) => ({
      ...current,
      status: 'connecting',
      message: null,
    }))
    try {
      const session = await connectWallet(wallet, DEFAULT_NETWORK)
      setWalletState((current) => ({
        ...current,
        status: 'connected',
        session,
        message: null,
      }))
    } catch (error) {
      setWalletState((current) => ({
        ...current,
        status: 'error',
        session: null,
        message:
          error instanceof Error ? error.message : 'Wallet connection failed.',
      }))
    }
  }, [selectedWallet, walletState.wallets])

  const disconnect = () => {
    setWalletState((current) => ({
      ...current,
      status: current.wallets.length > 0 ? 'ready' : 'error',
      session: null,
      message: null,
    }))
  }

  const setContractAddress = (value: string) => {
    const normalized = value.trim()
    setContractAddressState(normalized)
    if (normalized) {
      window.localStorage.setItem('veil-invoice:contract-address', normalized)
    } else {
      window.localStorage.removeItem('veil-invoice:contract-address')
    }
  }

  return (
    <div className="app-shell">
      <header className="site-header">
        <a className="brand" href="#create" aria-label="Veil Invoice home">
          <span className="brand-mark" aria-hidden="true">
            V
          </span>
          <span>
            <strong>Veil Invoice</strong>
            <small>Private proof desk</small>
          </span>
        </a>

        <nav className="page-nav" aria-label="Primary navigation">
          <a className={page === 'create' ? 'active' : ''} href="#create">
            <span>01</span> Create
          </a>
          <a className={page === 'verify' ? 'active' : ''} href="#verify">
            <span>02</span> Verify QR
          </a>
        </nav>

        <div className="wallet-control">
          {walletState.session !== null ? (
            <>
              <span className="network-dot" aria-hidden="true" />
              <div className="wallet-copy">
                <small>{walletState.session.config.networkId}</small>
                <span title={walletState.session.address}>
                  {walletState.session.address.slice(0, 8)}…
                  {walletState.session.address.slice(-5)}
                </span>
              </div>
              <button className="text-button" type="button" onClick={disconnect}>
                Disconnect
              </button>
            </>
          ) : (
            <>
              {walletState.wallets.length > 1 && (
                <select
                  aria-label="Wallet"
                  value={selectedWallet}
                  onChange={(event) =>
                    setSelectedWallet(Number(event.target.value))
                  }
                >
                  {walletState.wallets.map((wallet, index) => (
                    <option key={`${wallet.rdns}-${wallet.apiVersion}`} value={index}>
                      {wallet.name}
                    </option>
                  ))}
                </select>
              )}
              <button
                className="wallet-button"
                type="button"
                disabled={
                  walletState.status === 'checking' ||
                  walletState.status === 'connecting' ||
                  walletState.wallets.length === 0
                }
                onClick={connect}
              >
                {walletState.status === 'checking'
                  ? 'Finding wallet…'
                  : walletState.status === 'connecting'
                    ? 'Connecting…'
                    : 'Connect wallet'}
              </button>
            </>
          )}
        </div>
      </header>

      {walletState.message !== null && (
        <div className="global-notice" role="status">
          {walletState.message}
        </div>
      )}

      <main>
        {page === 'create' ? (
          <CreateInvoicePage
            session={walletState.session}
            contractAddress={contractAddress}
            onContractAddressChange={setContractAddress}
            onRequestConnect={connect}
          />
        ) : (
          <VerifyInvoicePage
            session={walletState.session}
            onRequestConnect={connect}
          />
        )}
      </main>

      <footer className="site-footer">
        <span>Midnight Network · Zero-knowledge invoice attestations</span>
        <span>Raw invoice fields stay off-chain</span>
      </footer>
    </div>
  )
}

export default App
