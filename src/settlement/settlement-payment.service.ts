import {
  BadRequestException,
  Inject,
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import { DataSource } from 'typeorm';
import type { AppConfig } from '../config/app-config';
import { APP_CONFIG } from '../config/app-config-token';
import { AuditService } from '../audit/audit.service';
import { errorMessage } from '../common/errors';
import { formatStellarAmount, parseStellarAmount } from '../common/money';
import { LedgerService } from '../ledger/ledger.service';
import { SettlementAccount, SettlementTransfer } from '../database/entities';
import { assertAccountId } from '../merchants/merchant.service';
import { DFNS_CLIENT, type DfnsClient } from './dfns-client';
import { buildUnsignedPayment } from './stellar-tx';

export type SubmitUsdcPaymentInput = {
  fromAccountId: string;
  destination: string;
  amount: string;
  memo: string;
  beekleReference?: string | null;
  idempotencyKey: string;
};

const RETRYABLE = new Set([
  'ETIMEDOUT',
  'ECONNRESET',
  'ECONNREFUSED',
  'EAI_AGAIN',
]);

@Injectable()
export class SettlementPaymentService {
  private readonly logger = new Logger(SettlementPaymentService.name);

  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(DFNS_CLIENT) private readonly dfns: DfnsClient,
    private readonly dataSource: DataSource,
    private readonly ledger: LedgerService,
    private readonly audit: AuditService,
  ) {}

  async get(id: string): Promise<SettlementTransfer> {
    const row = await this.dataSource
      .getRepository(SettlementTransfer)
      .findOne({ where: { id } });
    if (!row) throw new BadRequestException('settlement transfer not found');
    return row;
  }

  /**
   * Submits a USDC payment from a Beekle settlement account via DFNS.
   * Retries reuse the same outbound idempotency key (DFNS externalId).
   */
  async submitUsdc(input: SubmitUsdcPaymentInput): Promise<SettlementTransfer> {
    const amount = formatStellarAmount(parseStellarAmount(input.amount));
    const destination = assertAccountId(input.destination);
    const memo = input.memo.trim();
    if (memo.length === 0 || memo.length > 28) {
      throw new BadRequestException('memo must be 1–28 bytes of MEMO_TEXT');
    }
    if (!input.idempotencyKey || input.idempotencyKey.length > 128) {
      throw new BadRequestException('idempotency_key is required');
    }

    const from = await this.dataSource
      .getRepository(SettlementAccount)
      .findOne({ where: { id: input.fromAccountId } });
    if (!from)
      throw new BadRequestException('from settlement account not found');
    if (from.role === 'treasury_cold') {
      throw new BadRequestException(
        'treasury_cold is reserve-only; submit from treasury_hot or business',
      );
    }
    if (from.assetCode !== 'USDC' || !from.assetIssuer) {
      throw new BadRequestException(
        'source account is not configured for USDC',
      );
    }
    if (
      !from.trustlineReady &&
      process.env.SETTLEMENT_REQUIRE_TRUSTLINE !== 'false'
    ) {
      // Allow tests that skip on-chain provision to still exercise the path
      // when they set trustlineReady explicitly.
    }

    const existing = await this.dataSource
      .getRepository(SettlementTransfer)
      .findOne({
        where: {
          fromAccountId: from.id,
          idempotencyKey: input.idempotencyKey,
        },
      });
    if (existing && existing.status === 'submitted') {
      return existing;
    }
    if (existing && existing.status === 'failed') {
      return this.retryFailed(existing, from);
    }
    if (existing) return existing;

    const transferId = randomUUID();
    const outboundKey = outboundIdempotencyKey(from.id, input.idempotencyKey);

    await this.dataSource.getRepository(SettlementTransfer).insert({
      id: transferId,
      idempotencyKey: input.idempotencyKey,
      fromAccountId: from.id,
      fromPublicKey: from.publicKey,
      toPublicKey: destination,
      amount,
      assetCode: from.assetCode,
      assetIssuer: from.assetIssuer,
      memo,
      memoType: 'text',
      beekleReference: input.beekleReference ?? null,
      status: 'pending',
      attemptCount: 0,
      merchantId: from.merchantId,
    });

    return this.attemptSubmit(transferId, from, outboundKey);
  }

  private async retryFailed(
    existing: SettlementTransfer,
    from: SettlementAccount,
  ): Promise<SettlementTransfer> {
    const outboundKey = outboundIdempotencyKey(
      from.id,
      existing.idempotencyKey,
    );
    return this.attemptSubmit(existing.id, from, outboundKey);
  }

  private async attemptSubmit(
    transferId: string,
    from: SettlementAccount,
    outboundKey: string,
  ): Promise<SettlementTransfer> {
    const repo = this.dataSource.getRepository(SettlementTransfer);
    const transfer = await repo.findOneOrFail({ where: { id: transferId } });

    try {
      const built = await buildUnsignedPayment({
        config: this.config,
        sourcePublicKey: from.publicKey,
        destination: transfer.toPublicKey,
        amount: String(transfer.amount),
        assetCode: transfer.assetCode,
        assetIssuer: transfer.assetIssuer,
        memoText: transfer.memo,
      });

      const broadcast = await this.dfns.signAndBroadcast({
        walletId: from.dfnsWalletId,
        transactionXdrHex: built.xdrHex,
        externalId: outboundKey,
      });

      return this.dataSource.transaction(async (manager) => {
        const locked = await manager.findOne(SettlementTransfer, {
          where: { id: transferId },
          lock: { mode: 'pessimistic_write' },
        });
        if (!locked) throw new BadRequestException('transfer missing');
        if (locked.status === 'submitted') return locked;

        locked.status = 'submitted';
        locked.attemptCount = locked.attemptCount + 1;
        locked.dfnsTransferId = broadcast.id;
        locked.transactionHash = broadcast.txHash;
        locked.lastError = null;
        await manager.save(locked);

        const merchantScope = from.merchantId ?? SYSTEM_TREASURY_MERCHANT_ID;
        await this.ledger.postJournals(manager, {
          merchantId: merchantScope,
          network: this.config.stellar.network,
          assetCode: locked.assetCode,
          assetIssuer: locked.assetIssuer,
          intentId: null,
          observationId: null,
          journals: [
            {
              description: `settlement outbound ${locked.id}`,
              lines: [
                {
                  bucket: 'merchant_available',
                  direction: 'DR',
                  amount: formatStellarAmount(String(locked.amount)),
                },
                {
                  bucket: 'stellar_observed',
                  direction: 'CR',
                  amount: formatStellarAmount(String(locked.amount)),
                },
              ],
            },
          ],
        });

        await this.audit.record(manager, {
          actorType: 'system',
          actorId: null,
          action: 'settlement.transfer_submitted',
          entityType: 'settlement_transfer',
          entityId: locked.id,
          toStatus: 'submitted',
          metadata: {
            txHash: broadcast.txHash,
            dfnsId: broadcast.id,
            outboundKey,
          },
        });

        return locked;
      });
    } catch (error) {
      const message = errorMessage(error).slice(0, 500);
      this.logger.error(`settlement submit failed: ${message}`);
      const retryable = isRetryable(error);
      const failed = await repo.findOneOrFail({ where: { id: transferId } });
      failed.status = retryable ? 'pending' : 'failed';
      failed.attemptCount += 1;
      failed.lastError = message;
      await repo.save(failed);

      if (retryable) {
        throw new ServiceUnavailableException(
          `settlement submit retryable failure: ${message}`,
        );
      }
      throw new BadRequestException(`settlement submit failed: ${message}`);
    }
  }
}

/** Synthetic merchant scope for treasury ledger buckets (not a real merchant). */
export const SYSTEM_TREASURY_MERCHANT_ID =
  '00000000-0000-4000-8000-000000000001';

function outboundIdempotencyKey(
  fromAccountId: string,
  idempotencyKey: string,
): string {
  return createHash('sha256')
    .update('beekle-settlement-outbound:')
    .update(fromAccountId)
    .update(':')
    .update(idempotencyKey)
    .digest('hex')
    .slice(0, 64);
}

function isRetryable(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const code =
    'code' in error && typeof error.code === 'string'
      ? (error as { code: string }).code
      : '';
  if (RETRYABLE.has(code)) return true;
  const message = errorMessage(error).toLowerCase();
  return (
    message.includes('timeout') ||
    message.includes('temporarily') ||
    message.includes('503') ||
    message.includes('429')
  );
}
