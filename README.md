<a id="readme-top"></a>

<div align="center">
  <img src="ui/src/assets/hero.png" alt="ProveNow logo" width="180" />
  <p>
    Create and verify point-of-sale transaction commitments on the Midnight Network.
    <br />
    <a href="https://docs.midnight.network/"><strong>Explore the Midnight docs &raquo;</strong></a>
    <br />
    <br />
    <a href="#usage">View Usage</a>
    &middot;
    <a href="https://github.com/DancinParrot/midnight-hackathon-26/issues/new?labels=bug&template=bug-report---.md">Report Bug</a>
    &middot;
    <a href="https://github.com/othneildrew/Best-README-Template/issues/new?labels=enhancement&template=feature-request---.md">Request Feature</a>
  </p>

  <p>
    <a href="https://nodejs.org/"><img src="https://img.shields.io/badge/Node.js-22%2B-3C873A?style=for-the-badge&amp;logo=nodedotjs&amp;logoColor=white" alt="Node.js 22+" /></a>
    <a href="https://www.typescriptlang.org/"><img src="https://img.shields.io/badge/TypeScript-5%2F6-3178C6?style=for-the-badge&amp;logo=typescript&amp;logoColor=white" alt="TypeScript 5 and 6" /></a>
    <a href="https://react.dev/"><img src="https://img.shields.io/badge/React-19-20232A?style=for-the-badge&amp;logo=react&amp;logoColor=61DAFB" alt="React 19" /></a>
    <a href="https://midnight.network/"><img src="https://img.shields.io/badge/Midnight-Compact-111827?style=for-the-badge" alt="Midnight Compact" /></a>
  </p>
</div>

<details>
  <summary>Table of Contents</summary>
  <ol>
    <li>
      <a href="#about-the-project">About the Project</a>
      <ul>
        <li><a href="#privacy-model">Privacy Model</a></li>
        <li><a href="#built-with">Built With</a></li>
      </ul>
    </li>
    <li>
      <a href="#getting-started">Getting Started</a>
      <ul>
        <li><a href="#prerequisites">Prerequisites</a></li>
        <li><a href="#installation">Installation</a></li>
        <li><a href="#local-network">Local Network</a></li>
      </ul>
    </li>
    <li><a href="#usage">Usage</a></li>
    <li><a href="#testing">Testing</a></li>
    <li><a href="#roadmap">Roadmap</a></li>
    <li><a href="#contributing">Contributing</a></li>
    <li><a href="#license">License</a></li>
    <li><a href="#contact">Contact</a></li>
    <li><a href="#acknowledgments">Acknowledgments</a></li>
  </ol>
</details>

## About the Project
> 🏆 **Overall Winner — [MLH Midnight Hackathon, July 2026](https://midnight-hackathon-july-2026.devpost.com/)**

ProveNow is a privacy-preserving invoice application built on Midnight Network. A merchant can compose an invoice, commit its private contents to a Compact smart contract, and share a QR bearer document with an intended verifier. The verifier reconstructs the commitment locally and generates a zero-knowledge proof that the private invoice matches the public on-chain commitment.

The repository contains:

- A Compact contract with commitment creation, proof verification, and receipt-consumption circuits.
- A React application for deploying the contract, creating invoices, exporting QR proofs, and verifying them.
- A Midnight.js test harness for local, Preview, and Preprod networks.
- A Docker Compose stack with a local Midnight node, indexer, and proof server.

### Privacy Model

Only opaque 32-byte values are written to the public ledger:

- `paymentCommitments` binds the merchant target, amount, and complete invoice digest to a private nonce.
- `verificationRecords` records that a matching private opening was proven.
- `usedReceipts` stores a nullifier so a verified receipt cannot be consumed twice.

Raw merchant and customer details, invoice text, dates, currency, amount, nonce, and receipt secret are not stored directly on-chain. They are included in the generated QR proof document, so that QR is sensitive bearer data and must only be shared with the intended verifier.

### Built With

- [Compact](https://docs.midnight.network/compact)
- [Midnight.js](https://docs.midnight.network/develop/reference/midnight-api/)
- [React](https://react.dev/) and [Vite](https://vite.dev/)
- [TypeScript](https://www.typescriptlang.org/)
- [Vitest](https://vitest.dev/)
- [Docker Compose](https://docs.docker.com/compose/)

<p align="right">(<a href="#readme-top">back to top</a>)</p>

## Getting Started

Follow these steps to compile the contract, start a local Midnight network, and run the browser application.

### Prerequisites

- Node.js 22 or newer
- Yarn 1.22.22
- npm (for the `ui` workspace)
- Docker with the Compose plugin
- A Compact compiler compatible with `language_version 0.23`
- An injected Midnight browser wallet configured for the target network

Confirm the main tools are available:

```bash
node --version
yarn --version
docker compose version
compact --version
```

### Installation

From the repository root:

```bash
yarn install
npm --prefix ui install
yarn compile
```

`yarn compile` generates the contract JavaScript API and zero-knowledge proving assets under `contracts/managed/confidential-payment`.

### Local Network

1. Start the local node, indexer, and proof server:

   ```bash
   yarn env:up
   ```

2. Configure the browser wallet for the `Undeployed` network. Copy its unshielded NIGHT address and DUST address, then fund it:

   ```bash
   yarn fund:local
   ```

   For non-interactive funding:

   ```bash
   yarn fund:local \
     --night-address mn_addr_undeployed1... \
     --dust-address mn_dust_undeployed1... \
     --amount 50000
   ```

3. Ensure `ui/.env.local` targets the local network:

   ```dotenv
   VITE_CONTRACT_ADDRESS=
   VITE_MIDNIGHT_NETWORK=undeployed
   ```

4. Start the frontend:

   ```bash
   npm --prefix ui run dev
   ```

5. Open the URL printed by Vite, connect the wallet, and deploy the contract from the Create screen.

Stop the local stack when finished:

```bash
yarn env:down
```

<p align="right">(<a href="#readme-top">back to top</a>)</p>

## Usage

### Create an Invoice

1. Connect an injected Midnight wallet on the configured network.
2. Deploy a new confidential-payment contract or enter an existing 64-character contract address.
3. Fill in the invoice fields and select **Seal invoice**.
4. Wait for the proof transaction to be indexed, then download the generated QR image.
5. Share the QR only with the intended verifier; it contains the private opening material.

### Verify an Invoice

1. Open the **Verify QR** screen and upload the invoice QR image.
2. The application decodes the image and checks the commitment locally before requesting wallet access.
3. Connect a wallet on the network encoded in the QR.
4. Select **Verify against contract** to generate and submit the zero-knowledge proof.

The proof succeeds only when the private merchant target, amount, invoice digest, nonce, and receipt secret reproduce the committed values.

### Network Configuration

The frontend reads these Vite variables from `ui/.env.local`:

| Variable | Description | Default |
| --- | --- | --- |
| `VITE_MIDNIGHT_NETWORK` | Wallet network requested by the DApp | `preview` in code; this repository configures `undeployed` locally |
| `VITE_CONTRACT_ADDRESS` | Optional existing contract address | Empty |

The test harness supports `local`, `preview`, and `preprod`. Remote tests require a funded wallet seed or mnemonic in `.env.preview` or `.env.preprod`, for example:

```dotenv
MIDNIGHT_PREVIEW_SEED=your_hex_seed_without_0x
# Alternatively: MIDNIGHT_PREVIEW_MNEMONIC="your wallet recovery phrase"
MIDNIGHT_PROOF_SERVER=http://127.0.0.1:6300
```

Never commit wallet seeds, mnemonics, or generated QR proof documents.

<p align="right">(<a href="#readme-top">back to top</a>)</p>

## Testing

Run the full contract suite against the local Docker network:

```bash
yarn env:up
yarn test:local
yarn env:down
```

The suite checks empty initial state, opaque commitment creation, matching and mismatched private proofs, verification-before-consumption, replay protection, duplicate rejection, and network deployment.

Run the frontend checks separately:

```bash
npm --prefix ui run lint
npm --prefix ui run build
```

For a funded Preview or Preprod wallet, start the proof server and select the matching test script:

```bash
yarn proof:up
yarn test:preview
# or: yarn test:preprod
yarn proof:down
```

<p align="right">(<a href="#readme-top">back to top</a>)</p>

## Roadmap

- [x] Store opaque invoice commitments without raw invoice fields.
- [x] Verify private invoice openings with zero-knowledge proofs.
- [x] Prevent duplicate commitments, verifications, and receipt consumption.
- [x] Create and verify invoice QR proofs in the browser.
- [x] Support local, Preview, and Preprod contract tests.
- [ ] Expose receipt consumption in the browser workflow.
- [ ] Add automated component and end-to-end tests for the UI.
- [ ] Add API as a service.
- [ ] Add option for user to choose which data to include as private state.

See the [open issues](https://github.com/DancinParrot/midnight-hackathon-26/issues) for proposed features and known problems.

<p align="right">(<a href="#readme-top">back to top</a>)</p>

## Contributing

Contributions are what make the open source community such an amazing place to learn, inspire, and create. Any contributions you make are greatly appreciated.

1. Fork the Project
2. Create your Feature Branch (git checkout -b feature/AmazingFeature)
3. Commit your Changes (git commit -m 'Add some AmazingFeature')
4. Push to the Branch (git push origin feature/AmazingFeature)
5. Open a Pull Request

<p align="right">(<a href="#readme-top">back to top</a>)</p>

## License

Distributed under the MIT License. See LICENSE.txt for more information.

<p align="right">(<a href="#readme-top">back to top</a>)</p>

## Contact

- Questions and feature requests: [GitHub Issues](../../issues)
- Midnight Network: [midnight.network](https://midnight.network/)

<p align="right">(<a href="#readme-top">back to top</a>)</p>

## Acknowledgments

- [Midnight Network documentation](https://docs.midnight.network/)
- [Best README Template](https://github.com/othneildrew/Best-README-Template)

<p align="right">(<a href="#readme-top">back to top</a>)</p>
