import { Test } from '@nestjs/testing';
import { DataSource } from 'typeorm';
import { APP_CONFIG } from '../config/app-config-token';
import { AuditService } from '../audit/audit.service';
import { CIRCLE_USDC } from '../stellar/known-assets';
import { HORIZON_CLIENT } from '../stellar/horizon-client';
import { FakeHorizon } from '../../test/fake-horizon';
import { DailyReconciliationService } from './daily-reconciliation.service';
import { SYSTEM_TREASURY_MERCHANT_ID } from './settlement-payment.service';
import type { SettlementAccount } from '../database/entities';

describe('DailyReconciliationService', () => {
  const horizon = new FakeHorizon();
  const runs: unknown[] = [];
  const findings: unknown[] = [];

  const balances = new Map<string, string>([
    ['merchant_available', '10.0000000'],
    ['merchant_pending', '0.0000000'],
    ['review_held', '0.0000000'],
  ]);

  const dataSource = {
    getRepository: (entity: { name?: string }) => {
      const name = entity.name ?? '';
      if (name === 'SettlementAccount') {
        return {
          find: () =>
            Promise.resolve([
              {
                id: 'sa-1',
                network: 'testnet',
                role: 'treasury_hot',
                publicKey: 'GTESTTREASURYACCOUNT000000000000000000000000000',
                merchantId: null,
                assetCode: 'USDC',
                assetIssuer: CIRCLE_USDC.testnet.issuer,
                status: 'active',
              } satisfies Partial<SettlementAccount>,
            ]),
        };
      }
      if (name === 'LedgerAccount') {
        return {
          findOne: ({ where }: { where: { bucket: string } }) =>
            Promise.resolve({
              id: `acct-${where.bucket}`,
              merchantId: SYSTEM_TREASURY_MERCHANT_ID,
            }),
        };
      }
      if (name === 'LedgerBalance') {
        return {
          findOne: ({ where }: { where: { accountId: string } }) => {
            const bucket = where.accountId.replace('acct-', '');
            return Promise.resolve({
              balance: balances.get(bucket) ?? '0.0000000',
            });
          },
        };
      }
      return {
        find: () => Promise.resolve([]),
        findOne: () => Promise.resolve(null),
      };
    },
    transaction: (
      fn: (manager: {
        insert: (entity: unknown, row: unknown) => Promise<void>;
        query: () => Promise<void>;
      }) => Promise<void>,
    ) =>
      fn({
        insert: (entity: unknown, row: unknown) => {
          const name =
            typeof entity === 'function'
              ? (entity as { name: string }).name
              : '';
          if (name === 'ReconciliationRun') runs.push(row);
          if (name === 'ReconciliationFinding') findings.push(row);
          return Promise.resolve();
        },
        query: () => Promise.resolve(),
      }),
  };

  beforeEach(() => {
    horizon.reset();
    runs.length = 0;
    findings.length = 0;
    balances.set('merchant_available', '10.0000000');
  });

  async function service() {
    const moduleRef = await Test.createTestingModule({
      providers: [
        DailyReconciliationService,
        {
          provide: APP_CONFIG,
          useValue: {
            stellar: {
              network: 'testnet',
              acceptedAssets: [
                { code: 'USDC', issuer: CIRCLE_USDC.testnet.issuer },
              ],
            },
          },
        },
        { provide: HORIZON_CLIENT, useValue: horizon },
        { provide: DataSource, useValue: dataSource },
        {
          provide: AuditService,
          useValue: { record: () => Promise.resolve() },
        },
      ],
    }).compile();
    return moduleRef.get(DailyReconciliationService);
  }

  it('reports matched when on-chain equals available+pending+held', async () => {
    horizon.setAssetBalance('GTESTTREASURYACCOUNT000000000000000000000000000', {
      balance: '10.0000000',
    });
    const report = await (await service()).runAll();
    expect(report.unexplainedDifferences).toBe(0);
    expect(report.accounts[0].status).toBe('matched');
  });

  it('records a mismatch finding when balances diverge', async () => {
    horizon.setAssetBalance('GTESTTREASURYACCOUNT000000000000000000000000000', {
      balance: '9.0000000',
    });
    const report = await (await service()).runAll();
    expect(report.unexplainedDifferences).toBe(1);
    expect(report.accounts[0].status).toBe('mismatch');
    expect(findings.length).toBeGreaterThan(0);
  });
});
