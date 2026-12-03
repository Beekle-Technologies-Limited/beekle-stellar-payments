import { Injectable } from '@nestjs/common';
import { createHash, randomBytes } from 'node:crypto';
import { randomTestKeypair } from '../testing/random-keypair';
import type {
  CreateWalletInput,
  DfnsBroadcastResult,
  DfnsClient,
  DfnsWallet,
  SignAndBroadcastInput,
} from './dfns-client';

/**
 * In-process DFNS stand-in for unit and e2e tests. Generates local keypairs in
 * memory only. Seeds are never returned, logged, or persisted. Broadcast
 * records a synthetic tx hash derived from the XDR; it does not touch Horizon.
 */
@Injectable()
export class FakeDfnsClient implements DfnsClient {
  private readonly wallets = new Map<
    string,
    { wallet: DfnsWallet; secret: string }
  >();
  private readonly byExternalId = new Map<string, DfnsBroadcastResult>();
  readonly broadcasts: SignAndBroadcastInput[] = [];

  createWallet(input: CreateWalletInput): Promise<DfnsWallet> {
    const pair = randomTestKeypair();
    const id = `wa-fake-${randomBytes(8).toString('hex')}`;
    const wallet: DfnsWallet = {
      id,
      network: input.network,
      address: pair.publicKey,
      name: input.name,
      tags: [...input.tags],
    };
    this.wallets.set(id, { wallet, secret: pair.secret });
    return Promise.resolve({ ...wallet, tags: [...wallet.tags] });
  }

  getWallet(walletId: string): Promise<DfnsWallet> {
    const row = this.wallets.get(walletId);
    if (!row) {
      return Promise.reject(
        new Error(`fake DFNS wallet not found: ${walletId}`),
      );
    }
    return Promise.resolve({ ...row.wallet, tags: [...row.wallet.tags] });
  }

  /** Test helper: never expose this outside tests. */
  secretFor(walletId: string): string {
    const row = this.wallets.get(walletId);
    if (!row) throw new Error(`fake DFNS wallet not found: ${walletId}`);
    return row.secret;
  }

  signAndBroadcast(input: SignAndBroadcastInput): Promise<DfnsBroadcastResult> {
    const existing = this.byExternalId.get(input.externalId);
    if (existing) return Promise.resolve({ ...existing });
    if (!this.wallets.has(input.walletId)) {
      return Promise.reject(
        new Error(`fake DFNS wallet not found: ${input.walletId}`),
      );
    }
    this.broadcasts.push(input);
    const txHash = createHash('sha256')
      .update(input.externalId)
      .update(input.transactionXdrHex)
      .digest('hex');
    const result: DfnsBroadcastResult = {
      id: `tx-fake-${randomBytes(6).toString('hex')}`,
      status: 'Confirmed',
      txHash,
    };
    this.byExternalId.set(input.externalId, result);
    return Promise.resolve({ ...result });
  }
}
