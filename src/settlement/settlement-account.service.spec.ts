import { ConflictException } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { DataSource } from 'typeorm';
import { APP_CONFIG } from '../config/app-config-token';
import { AuditService } from '../audit/audit.service';
import { CIRCLE_USDC } from '../stellar/known-assets';
import { DFNS_CLIENT } from './dfns-client';
import { FakeDfnsClient } from './fake-dfns-client';
import { SettlementAccountService } from './settlement-account.service';

describe('SettlementAccountService', () => {
  const fake = new FakeDfnsClient();
  const saved: Record<string, unknown>[] = [];

  const config = {
    stellar: {
      network: 'testnet',
      passphrase: 'Test SDF Network ; September 2015',
      horizonUrl: 'https://horizon-testnet.stellar.org',
      acceptedAssets: [{ code: 'USDC', issuer: CIRCLE_USDC.testnet.issuer }],
    },
    integrations: { dfns: null },
  };

  function buildDataSource(existing: Record<string, unknown> | null = null) {
    const qb = {
      where: () => qb,
      andWhere: () => qb,
      getOne: () => Promise.resolve(existing),
    };
    return {
      getRepository: () => ({
        find: () => Promise.resolve(saved),
        findOne: () => Promise.resolve(null),
        createQueryBuilder: () => qb,
      }),
      transaction: (
        fn: (manager: {
          insert: (
            entity: unknown,
            row: Record<string, unknown>,
          ) => Promise<void>;
          findOneOrFail: () => Promise<Record<string, unknown>>;
        }) => Promise<unknown>,
      ) => {
        const manager = {
          insert: (_entity: unknown, row: Record<string, unknown>) => {
            saved.push(row);
            return Promise.resolve();
          },
          findOneOrFail: () => Promise.resolve(saved[0]),
        };
        return fn(manager);
      },
    };
  }

  beforeEach(() => {
    saved.length = 0;
  });

  it('creates a treasury_hot account through DFNS without storing a seed', async () => {
    const moduleRef = await Test.createTestingModule({
      providers: [
        SettlementAccountService,
        { provide: APP_CONFIG, useValue: config },
        { provide: DFNS_CLIENT, useValue: fake },
        { provide: DataSource, useValue: buildDataSource(null) },
        {
          provide: AuditService,
          useValue: { record: () => Promise.resolve() },
        },
      ],
    }).compile();

    const service = moduleRef.get(SettlementAccountService);
    const account = (await service.create({
      role: 'treasury_hot',
      provisionOnChain: false,
    })) as { role: string; publicKey: string; dfnsWalletId: string };

    expect(account.role).toBe('treasury_hot');
    expect(account.publicKey).toMatch(/^G[A-Z2-7]{55}$/);
    expect(JSON.stringify(account)).not.toMatch(/S[A-Z2-7]{55}/);
    const wallet = await fake.getWallet(account.dfnsWalletId);
    expect(wallet.address).toBe(account.publicKey);
  });

  it('rejects a second treasury_hot for the same network', async () => {
    const moduleRef = await Test.createTestingModule({
      providers: [
        SettlementAccountService,
        { provide: APP_CONFIG, useValue: config },
        { provide: DFNS_CLIENT, useValue: fake },
        {
          provide: DataSource,
          useValue: buildDataSource({ id: 'existing' }),
        },
        {
          provide: AuditService,
          useValue: { record: () => Promise.resolve() },
        },
      ],
    }).compile();

    const service = moduleRef.get(SettlementAccountService);
    await expect(
      service.create({ role: 'treasury_hot', provisionOnChain: false }),
    ).rejects.toBeInstanceOf(ConflictException);
  });
});
