import {
  Inject,
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { DataSource } from 'typeorm';
import type { AppConfig } from '../config/app-config';
import { APP_CONFIG } from '../config/app-config-token';
import { AuditService } from '../audit/audit.service';
import { errorMessage } from '../common/errors';
import { addAmounts, formatStellarAmount, stroops } from '../common/money';
import {
  LedgerAccount,
  LedgerBalance,
  ReconciliationFinding,
  ReconciliationRun,
  SettlementAccount,
} from '../database/entities';
import type { HorizonClient } from '../stellar/horizon-client';
import { HORIZON_CLIENT } from '../stellar/horizon-client';
import { SYSTEM_TREASURY_MERCHANT_ID } from './settlement-payment.service';

export type DailyReconAccountReport = {
  accountId: string;
  role: string;
  onChainBalance: string;
  internalAvailable: string;
  internalPending: string;
  internalHeld: string;
  internalTotal: string;
  difference: string;
  status: 'matched' | 'mismatch' | 'missing_on_chain';
  findings: Array<{ code: string; detail: string }>;
};

export type DailyReconReport = {
  network: string;
  runIds: string[];
  accounts: DailyReconAccountReport[];
  unexplainedDifferences: number;
};

/**
 * Daily on-chain vs internal ledger reconciliation for Beekle settlement
 * accounts. Compares Horizon USDC to available + pending (+ review_held).
 */
@Injectable()
export class DailyReconciliationService
  implements OnModuleInit, OnModuleDestroy
{
  private readonly logger = new Logger(DailyReconciliationService.name);
  private timer: NodeJS.Timeout | undefined;

  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(HORIZON_CLIENT) private readonly horizon: HorizonClient,
    private readonly dataSource: DataSource,
    private readonly audit: AuditService,
  ) {}

  onModuleInit(): void {
    const ms = Number(process.env.SETTLEMENT_RECON_INTERVAL_MS ?? '0');
    if (!Number.isFinite(ms) || ms <= 0) return;
    this.timer = setInterval(() => {
      void this.runAll().catch((error: unknown) => {
        this.logger.error(errorMessage(error));
      });
    }, ms);
    this.timer.unref();
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }

  async runAll(): Promise<DailyReconReport> {
    const accounts = await this.dataSource
      .getRepository(SettlementAccount)
      .find({
        where: { network: this.config.stellar.network, status: 'active' },
      });
    const reports: DailyReconAccountReport[] = [];
    const runIds: string[] = [];
    for (const account of accounts) {
      const result = await this.runForAccount(account);
      reports.push(result.report);
      runIds.push(result.runId);
    }
    const unexplained = reports.filter(
      (row) => row.status !== 'matched',
    ).length;
    return {
      network: this.config.stellar.network,
      runIds,
      accounts: reports,
      unexplainedDifferences: unexplained,
    };
  }

  async runForAccount(
    account: SettlementAccount,
  ): Promise<{ runId: string; report: DailyReconAccountReport }> {
    const merchantScope = account.merchantId ?? SYSTEM_TREASURY_MERCHANT_ID;
    const onChain = await this.horizon.getAccountAssetBalance(
      account.publicKey,
      { code: account.assetCode, issuer: account.assetIssuer },
    );

    const available = await this.bucketBalance(
      merchantScope,
      'merchant_available',
      account.assetCode,
      account.assetIssuer,
    );
    const pending = await this.bucketBalance(
      merchantScope,
      'merchant_pending',
      account.assetCode,
      account.assetIssuer,
    );
    const held = await this.bucketBalance(
      merchantScope,
      'review_held',
      account.assetCode,
      account.assetIssuer,
    );
    const internalTotal = formatStellarAmount(
      addAmounts(addAmounts(available, pending), held),
    );
    const onChainBalance = onChain.balance
      ? formatStellarAmount(onChain.balance)
      : '0.0000000';
    const findings: Array<{ code: string; detail: string }> = [];
    let status: DailyReconAccountReport['status'] = 'matched';

    if (!onChain.exists) {
      status = 'missing_on_chain';
      findings.push({
        code: 'ACCOUNT_MISSING_ON_CHAIN',
        detail: `Horizon does not know ${account.publicKey}`,
      });
    } else if (stroops(onChainBalance) !== stroops(internalTotal)) {
      status = 'mismatch';
      findings.push({
        code: 'ON_CHAIN_LEDGER_MISMATCH',
        detail: `on-chain ${onChainBalance} ${account.assetCode} vs internal ${internalTotal} (available ${available} + pending ${pending} + held ${held})`,
      });
    }

    const difference = signedStroopDifference(onChainBalance, internalTotal);

    const runId = randomUUID();
    await this.dataSource.transaction(async (manager) => {
      await manager.insert(ReconciliationRun, {
        id: runId,
        network: this.config.stellar.network,
        accountId: account.publicKey,
        onChainBalance,
        internalAvailable: available,
        internalPending: pending,
        internalTotal,
        difference,
        status,
        findingCount: findings.length,
        report: {
          role: account.role,
          held,
          findings,
        },
      });
      for (const finding of findings) {
        await manager.insert(ReconciliationFinding, {
          id: randomUUID(),
          merchantId: account.merchantId,
          network: this.config.stellar.network,
          accountId: account.publicKey,
          severity: 'high',
          code: finding.code,
          detail: finding.detail,
        });
        if (account.merchantId) {
          await manager.query(
            'UPDATE merchants SET settlement_paused = 1 WHERE id = ?',
            [account.merchantId],
          );
        }
      }
      await this.audit.record(manager, {
        actorType: 'system',
        actorId: null,
        action: 'settlement.daily_reconciliation',
        entityType: 'settlement_account',
        entityId: account.id,
        toStatus: status,
        metadata: {
          runId,
          onChainBalance,
          internalTotal,
          difference,
          findingCount: findings.length,
        },
      });
    });

    return {
      runId,
      report: {
        accountId: account.publicKey,
        role: account.role,
        onChainBalance,
        internalAvailable: available,
        internalPending: pending,
        internalHeld: held,
        internalTotal,
        difference,
        status,
        findings,
      },
    };
  }

  private async bucketBalance(
    merchantId: string,
    bucket: string,
    assetCode: string,
    assetIssuer: string | null,
  ): Promise<string> {
    const account = await this.dataSource.getRepository(LedgerAccount).findOne({
      where: {
        merchantId,
        bucket,
        network: this.config.stellar.network,
        assetCode,
        assetIssuer: assetIssuer as string | undefined,
      },
    });
    if (!account) return '0.0000000';
    const balance = await this.dataSource.getRepository(LedgerBalance).findOne({
      where: { accountId: account.id },
    });
    return balance ? formatStellarAmount(String(balance.balance)) : '0.0000000';
  }
}

function signedStroopDifference(left: string, right: string): string {
  const delta = stroops(left) - stroops(right);
  const sign = delta < 0n ? '-' : '';
  const abs = delta < 0n ? -delta : delta;
  const whole = abs / 10_000_000n;
  const fraction = (abs % 10_000_000n).toString().padStart(7, '0');
  return `${sign}${whole}.${fraction}`;
}
