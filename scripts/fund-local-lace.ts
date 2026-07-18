import { createInterface } from 'node:readline/promises';
import { stdin, stdout } from 'node:process';

import { nativeToken } from '@midnight-ntwrk/midnight-js-protocol/ledger';
import { setNetworkId } from '@midnight-ntwrk/midnight-js-network-id';
import type { EnvironmentConfiguration } from '@midnight-ntwrk/testkit-js';
import {
  DustAddress,
  type FacadeState,
  MidnightBech32m,
  UnshieldedAddress,
} from '@midnight-ntwrk/wallet-sdk';
import pino from 'pino';
import * as Rx from 'rxjs';
import { WebSocket } from 'ws';

import { LOCAL_CONFIG } from '../src/config.ts';
import {
  MidnightWalletProvider,
  syncWallet,
} from '../src/wallet.ts';

globalThis.WebSocket = WebSocket as unknown as typeof globalThis.WebSocket;

const GENESIS_MINT_WALLET_SEED =
  '0000000000000000000000000000000000000000000000000000000000000001';
const DEFAULT_NIGHT_AMOUNT = '50000';
const ATOMIC_UNITS_PER_NIGHT = 1_000_000n;
const CONFIRMATION_TIMEOUT_MS = 180_000;
const USAGE = `Fund a Lace wallet connected to the local Undeployed network.

Usage:
  yarn fund:local
  yarn fund:local --night-address <address> --dust-address <address> [--amount <NIGHT>]
  yarn fund:local --dust-only --dust-address <address>

Options:
  --night-address  Lace unshielded NIGHT address
  --dust-address   Lace public DUST address
  --amount         NIGHT to transfer (default: ${DEFAULT_NIGHT_AMOUNT})
  --dust-only      Retry DUST designation without transferring more NIGHT
  -h, --help       Show this help message`;

type FundingOptions = {
  nightAddress: string | null;
  dustAddress: string;
  amount: bigint | null;
};

const logger = pino({
  level: process.env['LOG_LEVEL'] ?? 'info',
  transport: { target: 'pino-pretty' },
});

function optionValue(args: readonly string[], name: string): string | null {
  const index = args.indexOf(name);
  if (index === -1) return null;
  const value = args[index + 1];
  if (value === undefined || value.startsWith('--')) {
    throw new Error(`${name} requires a value.`);
  }
  return value.trim();
}

function parseNightAmount(value: string): bigint {
  const normalized = value.trim();
  if (!/^\d+(?:\.\d{1,6})?$/.test(normalized)) {
    throw new Error('NIGHT amount must be positive with at most 6 decimals.');
  }
  const [whole, fraction = ''] = normalized.split('.');
  const amount =
    BigInt(whole) * ATOMIC_UNITS_PER_NIGHT +
    BigInt(fraction.padEnd(6, '0'));
  if (amount <= 0n) {
    throw new Error('NIGHT amount must be greater than zero.');
  }
  return amount;
}

async function readOptions(): Promise<FundingOptions> {
  const args = process.argv.slice(2);
  const requestedNightAddress = optionValue(args, '--night-address');
  const requestedDustAddress = optionValue(args, '--dust-address');
  const requestedAmount = optionValue(args, '--amount');
  const dustOnly = args.includes('--dust-only');

  if (dustOnly) {
    if (requestedNightAddress !== null || requestedAmount !== null) {
      throw new Error(
        '--dust-only cannot be combined with --night-address or --amount.',
      );
    }
    if (requestedDustAddress !== null) {
      return {
        nightAddress: null,
        dustAddress: requestedDustAddress,
        amount: null,
      };
    }

    const prompt = createInterface({ input: stdin, output: stdout });
    try {
      return {
        nightAddress: null,
        dustAddress: (
          await prompt.question('Lace undeployed DUST address: ')
        ).trim(),
        amount: null,
      };
    } finally {
      prompt.close();
    }
  }

  if (requestedNightAddress !== null && requestedDustAddress !== null) {
    return {
      nightAddress: requestedNightAddress,
      dustAddress: requestedDustAddress,
      amount: parseNightAmount(requestedAmount ?? DEFAULT_NIGHT_AMOUNT),
    };
  }

  if (requestedNightAddress !== null || requestedDustAddress !== null) {
    throw new Error(
      '--night-address and --dust-address must be provided together.',
    );
  }

  const prompt = createInterface({ input: stdin, output: stdout });
  try {
    const nightAddress = (
      await prompt.question('Lace undeployed unshielded NIGHT address: ')
    ).trim();
    const dustAddress = (
      await prompt.question('Lace undeployed DUST address: ')
    ).trim();
    const amountInput = (
      await prompt.question(`NIGHT amount (${DEFAULT_NIGHT_AMOUNT}): `)
    ).trim();
    return {
      nightAddress,
      dustAddress,
      amount: parseNightAmount(amountInput || DEFAULT_NIGHT_AMOUNT),
    };
  } finally {
    prompt.close();
  }
}

function decodeAddress<T>(
  value: string,
  codec: { decode(network: never, parsed: MidnightBech32m): T },
  label: string,
): T {
  try {
    const parsed = MidnightBech32m.parse(value);
    return codec.decode(LOCAL_CONFIG.networkId as never, parsed);
  } catch (reason) {
    const detail = reason instanceof Error ? reason.message : String(reason);
    throw new Error(`${label} is not a valid undeployed address: ${detail}`);
  }
}

async function assertLocalServices(): Promise<void> {
  const [node, indexer] = await Promise.all([
    fetch(`${LOCAL_CONFIG.node}/health`),
    fetch(LOCAL_CONFIG.indexer, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ query: 'query { block { height } }' }),
    }),
  ]);
  if (!node.ok) {
    throw new Error(`Local node health check failed with HTTP ${node.status}.`);
  }
  if (!indexer.ok) {
    throw new Error(`Local indexer check failed with HTTP ${indexer.status}.`);
  }
  const indexerPayload = (await indexer.json()) as {
    data?: { block?: { height?: number } };
    errors?: unknown[];
  };
  if (
    indexerPayload.errors?.length ||
    typeof indexerPayload.data?.block?.height !== 'number'
  ) {
    throw new Error('Local indexer is reachable but not ready.');
  }
  logger.info(`Local indexer ready at block ${indexerPayload.data.block.height}.`);
}

async function currentNightBalance(
  wallet: MidnightWalletProvider,
): Promise<bigint> {
  return Rx.firstValueFrom(
    wallet.wallet.state().pipe(
      Rx.map((state) => state.unshielded.balances[nativeToken().raw] ?? 0n),
      Rx.take(1),
    ),
  );
}

async function waitForSpendableDust(
  wallet: MidnightWalletProvider,
): Promise<void> {
  await Rx.firstValueFrom(
    wallet.wallet.state().pipe(
      Rx.tap((state) => {
        assertNoFailedTransaction(state, 'Genesis DUST registration');
        logger.info(
          `Genesis DUST: ${state.dust.balance(new Date())}; spendable coins: ${state.dust.availableCoins.length}`,
        );
      }),
      Rx.filter((state) => state.dust.availableCoins.length > 0),
      Rx.timeout({
        each: CONFIRMATION_TIMEOUT_MS,
        with: () =>
          Rx.throwError(
            () => new Error('Genesis wallet did not obtain spendable DUST in time.'),
          ),
      }),
    ),
  );
}

async function waitForNightTransfer(
  wallet: MidnightWalletProvider,
  maximumRemainingBalance: bigint,
): Promise<void> {
  await Rx.firstValueFrom(
    wallet.wallet.state().pipe(
      Rx.tap((state) => assertNoFailedTransaction(state, 'NIGHT transfer')),
      Rx.filter((state) => {
        const balance = state.unshielded.balances[nativeToken().raw] ?? 0n;
        return (
          state.pending.all.length === 0 &&
          state.unshielded.pendingCoins.length === 0 &&
          state.dust.pendingCoins.length === 0 &&
          state.dust.availableCoins.length > 0 &&
          balance <= maximumRemainingBalance
        );
      }),
      Rx.timeout({
        each: CONFIRMATION_TIMEOUT_MS,
        with: () =>
          Rx.throwError(
            () =>
              new Error(
                'NIGHT transfer or its DUST fee change was not indexed in time.',
              ),
          ),
      }),
    ),
  );
}

function assertNoFailedTransaction(
  state: FacadeState,
  operation: string,
): void {
  const failed = state.pending.all.find(
    (item) => 'result' in item && item.result.status !== 'SUCCESS',
  );
  if (failed !== undefined && 'result' in failed) {
    const failedSegments = failed.result.segments
      .filter((segment) => !segment.success)
      .map((segment) => segment.id)
      .join(', ');
    const segmentDetail = failedSegments ? `; failed segments: ${failedSegments}` : '';
    throw new Error(
      `${operation} failed on chain with status ${failed.result.status}${segmentDetail}.`,
    );
  }
}

async function waitForPendingTransaction(
  wallet: MidnightWalletProvider,
  operation: string,
): Promise<void> {
  await Rx.firstValueFrom(
    wallet.wallet.state().pipe(
      Rx.tap((state) => assertNoFailedTransaction(state, operation)),
      Rx.filter((state) => state.pending.all.length === 0),
      Rx.timeout({
        each: CONFIRMATION_TIMEOUT_MS,
        with: () =>
          Rx.throwError(
            () => new Error(`${operation} was not confirmed in time.`),
          ),
      }),
    ),
  );
}

async function main(): Promise<void> {
  if (process.argv.includes('--help') || process.argv.includes('-h')) {
    stdout.write(`${USAGE}\n`);
    return;
  }

  const options = await readOptions();
  const nightAddress =
    options.nightAddress === null
      ? null
      : decodeAddress(
          options.nightAddress,
          UnshieldedAddress.codec,
          'NIGHT address',
        );
  const dustAddress = decodeAddress(
    options.dustAddress,
    DustAddress.codec,
    'DUST address',
  );

  await assertLocalServices();
  setNetworkId(LOCAL_CONFIG.networkId);
  const environment: EnvironmentConfiguration = {
    walletNetworkId: LOCAL_CONFIG.networkId,
    ...LOCAL_CONFIG,
  };
  const wallet = await MidnightWalletProvider.build(logger, environment, {
    kind: 'seed',
    value: GENESIS_MINT_WALLET_SEED,
  });

  await wallet.start();
  try {
    await syncWallet(logger, wallet.wallet);

    const initialState = await Rx.firstValueFrom(wallet.wallet.state());
    if (initialState.dust.availableCoins.length === 0) {
      logger.info('Registering genesis NIGHT for transaction-fee DUST...');
      const registrationId = await wallet.registerNightForDust();
      if (registrationId !== null) {
        logger.info(`Genesis DUST registration submitted: ${registrationId}`);
      }
      await waitForSpendableDust(wallet);
    }

    if (nightAddress !== null && options.amount !== null) {
      const startingBalance = await currentNightBalance(wallet);
      if (startingBalance < options.amount) {
        throw new Error(
          `Genesis wallet has ${startingBalance} atomic NIGHT, less than the requested ${options.amount}.`,
        );
      }

      logger.info(
        `Transferring ${options.amount} atomic NIGHT to ${options.nightAddress}...`,
      );
      const transferId = await wallet.transferNight(nightAddress, options.amount);
      logger.info(`NIGHT transfer submitted: ${transferId}`);
      await waitForNightTransfer(wallet, startingBalance - options.amount);
    } else {
      logger.info('Skipping NIGHT transfer; retrying DUST designation only.');
    }

    logger.info(`Designating genesis NIGHT generation to ${options.dustAddress}...`);
    const designationId = await wallet.registerNightForDust(dustAddress);
    if (designationId === null) {
      throw new Error('Genesis wallet has no remaining NIGHT to designate.');
    }
    logger.info(`DUST designation submitted: ${designationId}`);
    await waitForPendingTransaction(wallet, 'DUST designation');

    logger.info('Local Lace funding confirmed successfully.');
    logger.info(
      'Genesis DUST generation now targets this Lace DUST address; designating another address later replaces it.',
    );
    logger.info('Resync Lace on Undeployed before deploying the contract.');
  } finally {
    await wallet.stop();
  }
}

main().catch((reason: unknown) => {
  logger.error(reason instanceof Error ? reason.stack ?? reason.message : String(reason));
  process.exitCode = 1;
});
