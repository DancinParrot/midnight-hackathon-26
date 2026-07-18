import { setNetworkId } from '@midnight-ntwrk/midnight-js-network-id';
import { getConfig } from '../config.js';
import { execFile } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import pino from 'pino';

import {
  type EnvironmentConfiguration,
  waitForFunds,
} from '@midnight-ntwrk/testkit-js';

import {
  MidnightWalletProvider,
  syncWallet,
  type WalletSecret,
} from '../wallet.js';

import {
  deployContract,
} from '@midnight-ntwrk/midnight-js-contracts';
import { CompiledContract } from '@midnight-ntwrk/midnight-js-protocol/compact-js';
import * as Rx from 'rxjs';

import { buildProviders, type DefaultProviders } from '../providers.js';

import {
  Contract,
  ledger,
  zkConfigPath,
} from '../../contracts/index.js';

import {
  createCircuitContext,
  createConstructorContext,
  dummyContractAddress,
  type ChargedState,
  type CircuitContext,
  type CircuitResults,
  type ConstructorContext,
  type ConstructorResult,
  type StateValue,
  type WitnessContext,
} from '@midnight-ntwrk/compact-runtime';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

type PaymentIntent = {
  merchantTarget: Uint8Array;
  amount: bigint;
  invoiceDigest: Uint8Array;
};

type PaymentPrivateState = {
  intent: PaymentIntent;
  nonce: Uint8Array;
  receiptSecret: Uint8Array;
};

type LedgerSet = {
  isEmpty(): boolean;
  size(): bigint;
  member(value: Uint8Array): boolean;
  [Symbol.iterator](): Iterator<Uint8Array>;
};

type PaymentLedger = {
  paymentCommitments: LedgerSet;
  verificationRecords: LedgerSet;
  usedReceipts: LedgerSet;
};

type PaymentWitnesses = {
  paymentIntent(
    context: WitnessContext<PaymentLedger, PaymentPrivateState>,
  ): [PaymentPrivateState, PaymentIntent];
  paymentNonce(
    context: WitnessContext<PaymentLedger, PaymentPrivateState>,
  ): [PaymentPrivateState, Uint8Array];
  receiptSecret(
    context: WitnessContext<PaymentLedger, PaymentPrivateState>,
  ): [PaymentPrivateState, Uint8Array];
};

type PaymentCircuit = (
  context: CircuitContext<PaymentPrivateState>,
) => CircuitResults<PaymentPrivateState, []>;

type PaymentContract = {
  initialState(
    context: ConstructorContext<PaymentPrivateState>,
  ): ConstructorResult<PaymentPrivateState>;
  circuits: {
    createPaymentCommitment: PaymentCircuit;
    verifyPaymentProof: PaymentCircuit;
    consumeReceipt: PaymentCircuit;
  };
};

type CompiledPaymentModule = {
  Contract: new (witnesses: PaymentWitnesses) => PaymentContract;
  ledger(state: StateValue | ChargedState): PaymentLedger;
};

type CircuitId = keyof PaymentContract['circuits'];

const execFileAsync = promisify(execFile);
const CONTRACT_SOURCE = path.resolve(
  process.cwd(),
  'contracts',
  'confidential-payment.compact',
);
const TEST_COIN_PUBLIC_KEY = '00'.repeat(32);

const ALICE_LOCAL_SEED =
  '0000000000000000000000000000000000000000000000000000000000000001';
const PRIVATE_STATE_ID = 'confidentialPaymentPrivateState';
const DUST_TIMEOUT_MS = 3 * 60_000;

const bytes = (value: number): Uint8Array =>
  Uint8Array.from({ length: 32 }, () => value);

const logger = pino({
  level: process.env['LOG_LEVEL'] ?? 'info',
  transport: { target: 'pino-pretty' },
});

const network = process.env['MIDNIGHT_NETWORK'] ?? 'local';

const makePrivateState = (): PaymentPrivateState => ({
  intent: {
    merchantTarget: bytes(0x11),
    amount: 1_250n,
    invoiceDigest: bytes(0x55),
  },
  nonce: bytes(0x22),
  receiptSecret: bytes(0x33),
});

const paymentWitnesses: PaymentWitnesses = {
  paymentIntent: (context) => [
    context.privateState,
    context.privateState.intent,
  ],
  paymentNonce: (context) => [
    context.privateState,
    context.privateState.nonce,
  ],
  receiptSecret: (context) => [
    context.privateState,
    context.privateState.receiptSecret,
  ],
};

const compiledContract = CompiledContract.make(
  'ConfidentialPaymentContract',
  Contract,
).pipe(
  CompiledContract.withWitnesses(paymentWitnesses),
  CompiledContract.withCompiledFileAssets(zkConfigPath),
);

function resolveSecret(net: string): WalletSecret {
  if (net === 'local') return { kind: 'seed', value: ALICE_LOCAL_SEED };

  const upper = net.toUpperCase();
  const mnemonicEnv = `MIDNIGHT_${upper}_MNEMONIC`;
  const seedEnv = `MIDNIGHT_${upper}_SEED`;
  const mnemonic = process.env[mnemonicEnv]?.trim().replace(/\s+/g, ' ');
  const seedHex = process.env[seedEnv]?.trim();

  if (mnemonic && seedHex) {
    throw new Error(
      `Set only one of ${mnemonicEnv} or ${seedEnv} (both are defined).`,
    );
  }
  if (mnemonic) {
    return { kind: 'mnemonic', value: mnemonic };
  }
  if (seedHex) {
    if (!/^[0-9a-fA-F]+$/.test(seedHex) || seedHex.length % 2 !== 0) {
      throw new Error(
        `${seedEnv} must be a hex string of even length (no 0x prefix).`,
      );
    }
    return { kind: 'seed', value: seedHex };
  }
  throw new Error(
    `Either ${mnemonicEnv} or ${seedEnv} is required for network '${net}'. ` +
      `Set one in .env.${net} or the shell.`,
  );
}

describe('Confidential Payment Contract', () => {
  let artifactsDirectory: string | undefined;
  let compiledModule: CompiledPaymentModule;
  let wallet: MidnightWalletProvider | undefined;
  let providers: DefaultProviders;

  const config = getConfig();
  const secret = resolveSecret(network);
  const isRemote = network !== 'local';
  const syncTimeoutMs = Number(
    process.env['MIDNIGHT_SYNC_TIMEOUT_MS'] ??
      (isRemote ? 60 * 60_000 : 10 * 60_000),
  );

  beforeAll(async () => {
    artifactsDirectory = await mkdtemp(
      path.resolve(process.cwd(), '.confidential-payment-test-'),
    );

    await execFileAsync(
      'compact',
      [
        'compile',
        '--skip-zk',
        CONTRACT_SOURCE,
        artifactsDirectory,
      ],
      { cwd: process.cwd() },
    );

    const moduleUrl = pathToFileURL(
      path.join(artifactsDirectory, 'contract', 'index.js'),
    ).href;
    compiledModule = (await import(
      /* @vite-ignore */ moduleUrl
    )) as CompiledPaymentModule;

    setNetworkId(config.networkId);

    const envConfig: EnvironmentConfiguration = {
      walletNetworkId: config.networkId,
      networkId: config.networkId,
      indexer: config.indexer,
      indexerWS: config.indexerWS,
      node: config.node,
      nodeWS: config.nodeWS,
      faucet: config.faucet,
      proofServer: config.proofServer,
    };

    wallet = await MidnightWalletProvider.build(logger, envConfig, secret);
    await wallet.start();
    await syncWallet(logger, wallet.wallet, syncTimeoutMs);

    // Ensure both local genesis and faucet-funded remote wallets can pay fees.
    const nightBalance = await waitForFunds(
      wallet.wallet,
      envConfig,
      false,
      wallet.unshieldedKeystore,
    );
    if (nightBalance <= 0n) {
      throw new Error(`Wallet has no NIGHT on '${network}'.`);
    }
    logger.info(`Wallet NIGHT balance on '${network}': ${nightBalance}`);

    await Rx.firstValueFrom(
      wallet.wallet.state().pipe(
        Rx.filter((state) => state.dust.availableCoins.length > 0),
        Rx.timeout({
          each: DUST_TIMEOUT_MS,
          with: () =>
            Rx.throwError(
              () => new Error(`Wallet has no spendable DUST on '${network}'.`),
            ),
        }),
      ),
    );

    providers = buildProviders(wallet, zkConfigPath, config);
    logger.info(`Providers initialized on '${network}'. Ready to test!`);
  });

  afterAll(async () => {
    try {
      await wallet?.stop();
    } finally {
      if (artifactsDirectory !== undefined) {
        await rm(artifactsDirectory, { recursive: true, force: true });
      }
    }
  });

  function createHarness() {
    const contract = new compiledModule.Contract(paymentWitnesses);
    const privateState = makePrivateState();
    const initialState = contract.initialState(
      createConstructorContext(privateState, TEST_COIN_PUBLIC_KEY),
    );
    let context = createCircuitContext(
      dummyContractAddress(),
      initialState.currentZswapLocalState,
      initialState.currentContractState,
      initialState.currentPrivateState,
    );

    return {
      call(circuitId: CircuitId) {
        const result = contract.circuits[circuitId](context);
        context = result.context;
        return result;
      },
      ledger() {
        return compiledModule.ledger(context.currentQueryContext.state);
      },
      updatePrivateState(
        update: (current: PaymentPrivateState) => PaymentPrivateState,
      ) {
        context.currentPrivateState = update(context.currentPrivateState);
      },
    };
  }

  it('starts with empty public state', () => {
    const harness = createHarness();
    const state = harness.ledger();

    expect(state.paymentCommitments.isEmpty()).toBe(true);
    expect(state.verificationRecords.isEmpty()).toBe(true);
    expect(state.usedReceipts.isEmpty()).toBe(true);
  });

  it('creates only an opaque payment commitment on the ledger', () => {
    const harness = createHarness();

    harness.call('createPaymentCommitment');

    const state = harness.ledger();
    const [commitment] = [...state.paymentCommitments];
    expect(state.paymentCommitments.size()).toBe(1n);
    expect(state.verificationRecords.isEmpty()).toBe(true);
    expect(state.usedReceipts.isEmpty()).toBe(true);
    expect(commitment).toHaveLength(32);
    expect(commitment).not.toEqual(makePrivateState().intent.merchantTarget);
  });

  it('verifies a proof whose private merchant and amount match the commitment', () => {
    const harness = createHarness();

    harness.call('createPaymentCommitment');
    const result = harness.call('verifyPaymentProof');

    const state = harness.ledger();
    expect(result.proofData.privateTranscriptOutputs).toHaveLength(3);
    expect(state.paymentCommitments.size()).toBe(1n);
    expect(state.verificationRecords.size()).toBe(1n);
    expect(state.usedReceipts.isEmpty()).toBe(true);
  });

  it.each([
    {
      mismatch: 'merchant target',
      update: (state: PaymentPrivateState): PaymentPrivateState => ({
        ...state,
        intent: { ...state.intent, merchantTarget: bytes(0x44) },
      }),
    },
    {
      mismatch: 'amount',
      update: (state: PaymentPrivateState): PaymentPrivateState => ({
        ...state,
        intent: { ...state.intent, amount: state.intent.amount + 1n },
      }),
    },
  ])('rejects a proof with a mismatched $mismatch', ({ update }) => {
    const harness = createHarness();
    harness.call('createPaymentCommitment');
    harness.updatePrivateState(update);

    expect(() => harness.call('verifyPaymentProof')).toThrow(
      'payment proof does not match a commitment',
    );
    expect(harness.ledger().verificationRecords.isEmpty()).toBe(true);
  });

  it('requires successful verification before consuming a receipt', () => {
    const harness = createHarness();
    harness.call('createPaymentCommitment');

    expect(() => harness.call('consumeReceipt')).toThrow(
      'payment proof has not been verified',
    );
    expect(harness.ledger().usedReceipts.isEmpty()).toBe(true);
  });

  it('consumes a verified receipt exactly once', () => {
    const harness = createHarness();
    harness.call('createPaymentCommitment');
    harness.call('verifyPaymentProof');

    harness.call('consumeReceipt');

    expect(harness.ledger().usedReceipts.size()).toBe(1n);
    expect(() => harness.call('consumeReceipt')).toThrow(
      'receipt already consumed',
    );
    expect(harness.ledger().usedReceipts.size()).toBe(1n);
  });

  it('rejects duplicate commitments and verification records', () => {
    const harness = createHarness();
    harness.call('createPaymentCommitment');

    expect(() => harness.call('createPaymentCommitment')).toThrow(
      'payment commitment already exists',
    );

    harness.call('verifyPaymentProof');
    expect(() => harness.call('verifyPaymentProof')).toThrow(
      'payment proof already verified',
    );
  });
  it('deploys the contract to the configured network', async () => {
    const deployed = await deployContract(providers, {
      compiledContract,
      privateStateId: PRIVATE_STATE_ID,
      initialPrivateState: makePrivateState(),
    });

    const contractAddress = deployed.deployTxData.public.contractAddress;
    logger.info(`Contract deployed at: ${contractAddress}`);
    expect(contractAddress.length).toBeGreaterThan(0);

    const contractState = await providers.publicDataProvider.queryContractState(
      contractAddress,
    );
    expect(contractState).not.toBeNull();
    if (contractState === null) {
      throw new Error(`Contract ${contractAddress} was not indexed.`);
    }

    const state = ledger(contractState.data);
    expect(state.paymentCommitments.isEmpty()).toBe(true);
    expect(state.verificationRecords.isEmpty()).toBe(true);
    expect(state.usedReceipts.isEmpty()).toBe(true);
  });
});
