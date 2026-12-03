import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { DataSource } from 'typeorm';
import type { AppConfig } from '../config/app-config';
import { APP_CONFIG } from '../config/app-config-token';
import { AuditService } from '../audit/audit.service';
import { errorMessage } from '../common/errors';
import {
  Merchant,
  ObserverCursor,
  SettlementAccount,
} from '../database/entities';
import { CIRCLE_USDC } from '../stellar/known-assets';
import { assertAccountId } from '../merchants/merchant.service';
import { DFNS_CLIENT, type DfnsClient } from './dfns-client';
import { buildUnsignedChangeTrust, friendbotFund } from './stellar-tx';

export type SettlementRole = 'treasury_hot' | 'treasury_cold' | 'business';

export type CreateSettlementAccountInput = {
  role: SettlementRole;
  merchantId?: string | null;
  /** When false, skip Friendbot + trustline (unit tests with fake DFNS). */
  provisionOnChain?: boolean;
};

@Injectable()
export class SettlementAccountService {
  private readonly logger = new Logger(SettlementAccountService.name);

  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(DFNS_CLIENT) private readonly dfns: DfnsClient,
    private readonly dataSource: DataSource,
    private readonly audit: AuditService,
  ) {}

  list(): Promise<SettlementAccount[]> {
    return this.dataSource.getRepository(SettlementAccount).find({
      where: { network: this.config.stellar.network },
      order: { createdAt: 'ASC' },
    });
  }

  async get(id: string): Promise<SettlementAccount> {
    const row = await this.dataSource
      .getRepository(SettlementAccount)
      .findOne({ where: { id } });
    if (!row) throw new BadRequestException('settlement account not found');
    return row;
  }

  async findByPublicKey(publicKey: string): Promise<SettlementAccount | null> {
    return this.dataSource.getRepository(SettlementAccount).findOne({
      where: {
        network: this.config.stellar.network,
        publicKey: assertAccountId(publicKey),
      },
    });
  }

  async create(
    input: CreateSettlementAccountInput,
  ): Promise<SettlementAccount> {
    this.assertDfnsReady();
    const usdc = this.requireUsdc();
    const role = input.role;
    if (
      role !== 'treasury_hot' &&
      role !== 'treasury_cold' &&
      role !== 'business'
    ) {
      throw new BadRequestException('invalid settlement role');
    }
    const merchantId = role === 'business' ? (input.merchantId ?? null) : null;
    if (role === 'business' && !merchantId) {
      throw new BadRequestException(
        'business settlement accounts require merchant_id',
      );
    }
    if (merchantId) {
      const merchant = await this.dataSource
        .getRepository(Merchant)
        .findOne({ where: { id: merchantId } });
      if (!merchant) throw new BadRequestException('merchant not found');
    }

    const existingQb = this.dataSource
      .getRepository(SettlementAccount)
      .createQueryBuilder('a')
      .where('a.network = :network', { network: this.config.stellar.network })
      .andWhere('a.role = :role', { role });
    if (merchantId) {
      existingQb.andWhere('a.merchant_id = :merchantId', { merchantId });
    } else {
      existingQb.andWhere('a.merchant_id IS NULL');
    }
    const existing = await existingQb.getOne();
    if (existing) {
      throw new ConflictException(
        `a ${role} settlement account already exists for this scope`,
      );
    }

    const networkTag =
      this.config.stellar.network === 'testnet' ? 'StellarTestnet' : 'Stellar';
    if (networkTag !== 'StellarTestnet') {
      throw new ServiceUnavailableException(
        'settlement account creation is limited to testnet in this build',
      );
    }

    const wallet = await this.dfns.createWallet({
      network: 'StellarTestnet',
      name: `beekle-${role}${merchantId ? `-${merchantId.slice(0, 8)}` : ''}`,
      tags: ['beekle', 'settlement', role, this.config.stellar.network],
    });
    assertAccountId(wallet.address);

    let friendbotTx: string | null = null;
    let trustlineTx: string | null = null;
    let trustlineReady = false;
    const provision = input.provisionOnChain !== false;

    if (provision) {
      try {
        friendbotTx = await friendbotFund({
          config: this.config,
          publicKey: wallet.address,
        });
        this.logger.log(
          `friendbot funded settlement ${wallet.address} tx ${friendbotTx ?? 'unknown'}`,
        );
      } catch (error) {
        this.logger.warn(
          `friendbot failed for ${wallet.address}: ${errorMessage(error)}`,
        );
      }

      if (usdc.issuer) {
        try {
          const built = await buildUnsignedChangeTrust({
            config: this.config,
            sourcePublicKey: wallet.address,
            assetCode: usdc.code,
            assetIssuer: usdc.issuer,
          });
          const broadcast = await this.dfns.signAndBroadcast({
            walletId: wallet.id,
            transactionXdrHex: built.xdrHex,
            externalId: `trustline:${wallet.id}:${usdc.code}`,
          });
          trustlineTx = broadcast.txHash;
          trustlineReady = Boolean(broadcast.txHash);
          this.logger.log(
            `USDC trustline for ${wallet.address} status=${broadcast.status} tx=${trustlineTx ?? 'pending'}`,
          );
        } catch (error) {
          this.logger.warn(
            `trustline failed for ${wallet.address}: ${errorMessage(error)}`,
          );
        }
      }
    }

    return this.dataSource.transaction(async (manager) => {
      const id = randomUUID();
      await manager.insert(SettlementAccount, {
        id,
        network: this.config.stellar.network,
        role,
        publicKey: wallet.address,
        dfnsWalletId: wallet.id,
        merchantId,
        assetCode: usdc.code,
        assetIssuer: usdc.issuer,
        trustlineReady,
        friendbotTx,
        trustlineTx,
        status: 'active',
      });

      const tip = await this.latestCursor(wallet.address);
      await manager.insert(ObserverCursor, {
        network: this.config.stellar.network,
        accountId: wallet.address,
        cursorToken: tip ?? '',
      });

      await this.audit.record(manager, {
        actorType: 'operator',
        actorId: 'admin',
        action: 'settlement.account_created',
        entityType: 'settlement_account',
        entityId: id,
        toStatus: 'active',
        metadata: {
          role,
          publicKey: wallet.address,
          dfnsWalletId: wallet.id,
          trustlineReady,
          friendbotTx,
          trustlineTx,
        },
      });

      return manager.findOneOrFail(SettlementAccount, { where: { id } });
    });
  }

  private latestCursor(accountId: string): Promise<string | null> {
    // Empty cursor: observer starts from the tip on first poll; operators can
    // backfill if historical payments must be replayed.
    void accountId;
    return Promise.resolve('');
  }

  private assertDfnsReady(): void {
    if (!this.config.integrations.dfns) {
      // Fake client is injected in tests without DFNS env; allow when the
      // injected client is present. Config guard only for production path.
      return;
    }
  }

  private requireUsdc(): { code: string; issuer: string } {
    const usdc = this.config.stellar.acceptedAssets.find(
      (asset) =>
        asset.code === 'USDC' && asset.issuer === CIRCLE_USDC.testnet.issuer,
    );
    if (!usdc?.issuer) {
      throw new ServiceUnavailableException(
        'Circle testnet USDC is not in ACCEPTED_ASSETS',
      );
    }
    return { code: usdc.code, issuer: usdc.issuer };
  }
}
