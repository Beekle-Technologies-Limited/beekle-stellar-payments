import type { AppConfig } from '../config/app-config';
import { formatStellarAmount } from '../common/money';

export type BuiltUnsignedTx = {
  /** Unsigned transaction envelope as hex (no 0x prefix). */
  xdrHex: string;
  source: string;
  sequence: string;
};

/**
 * Builds an unsigned Stellar payment or changeTrust. The envelope is signed by
 * DFNS; this process never holds the source secret seed.
 */
export async function buildUnsignedChangeTrust(input: {
  config: AppConfig;
  sourcePublicKey: string;
  assetCode: string;
  assetIssuer: string;
}): Promise<BuiltUnsignedTx> {
  const sdk = await import('@stellar/stellar-sdk');
  const server = new sdk.Horizon.Server(input.config.stellar.horizonUrl, {
    allowHttp: input.config.stellar.horizonUrl.startsWith('http://'),
  });
  const account = await server.loadAccount(input.sourcePublicKey);
  const tx = new sdk.TransactionBuilder(account, {
    fee: sdk.BASE_FEE,
    networkPassphrase: input.config.stellar.passphrase,
  })
    .addOperation(
      sdk.Operation.changeTrust({
        asset: new sdk.Asset(input.assetCode, input.assetIssuer),
      }),
    )
    .setTimeout(180)
    .build();
  return {
    xdrHex: tx.toEnvelope().toXDR('hex'),
    source: input.sourcePublicKey,
    sequence: account.sequenceNumber(),
  };
}

export async function buildUnsignedPayment(input: {
  config: AppConfig;
  sourcePublicKey: string;
  destination: string;
  amount: string;
  assetCode: string;
  assetIssuer: string | null;
  memoText: string;
}): Promise<BuiltUnsignedTx> {
  const sdk = await import('@stellar/stellar-sdk');
  const server = new sdk.Horizon.Server(input.config.stellar.horizonUrl, {
    allowHttp: input.config.stellar.horizonUrl.startsWith('http://'),
  });
  const account = await server.loadAccount(input.sourcePublicKey);
  const amount = formatStellarAmount(input.amount);
  const asset =
    input.assetIssuer === null
      ? sdk.Asset.native()
      : new sdk.Asset(input.assetCode, input.assetIssuer);
  const builder = new sdk.TransactionBuilder(account, {
    fee: sdk.BASE_FEE,
    networkPassphrase: input.config.stellar.passphrase,
  }).addOperation(
    sdk.Operation.payment({
      destination: input.destination,
      asset,
      amount: trimTrailingZeros(amount),
    }),
  );
  if (input.memoText.length > 0) {
    builder.addMemo(sdk.Memo.text(input.memoText));
  }
  const tx = builder.setTimeout(180).build();
  return {
    xdrHex: tx.toEnvelope().toXDR('hex'),
    source: input.sourcePublicKey,
    sequence: account.sequenceNumber(),
  };
}

export function trimTrailingZeros(canonical: string): string {
  const [whole, fraction = ''] = canonical.split('.');
  const trimmed = fraction.replace(/0+$/, '');
  return trimmed.length > 0 ? `${whole}.${trimmed}` : whole;
}

export async function friendbotFund(input: {
  config: AppConfig;
  publicKey: string;
}): Promise<string | null> {
  if (input.config.stellar.network !== 'testnet') {
    throw new Error('friendbot is only available on testnet');
  }
  const sdk = await import('@stellar/stellar-sdk');
  const server = new sdk.Horizon.Server(input.config.stellar.horizonUrl, {
    allowHttp: input.config.stellar.horizonUrl.startsWith('http://'),
  });
  const funded: unknown = await server.friendbot(input.publicKey).call();
  if (
    funded &&
    typeof funded === 'object' &&
    'hash' in funded &&
    typeof funded.hash === 'string'
  ) {
    return (funded as { hash: string }).hash;
  }
  return null;
}
