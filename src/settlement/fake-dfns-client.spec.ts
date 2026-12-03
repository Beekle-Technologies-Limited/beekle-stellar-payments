import { FakeDfnsClient } from './fake-dfns-client';

describe('FakeDfnsClient', () => {
  it('creates wallets without exposing seeds', async () => {
    const client = new FakeDfnsClient();
    const wallet = await client.createWallet({
      network: 'StellarTestnet',
      name: 'treasury-hot',
      tags: ['treasury_hot'],
    });
    expect(wallet.address).toMatch(/^G[A-Z2-7]{55}$/);
    expect(wallet.id).toMatch(/^wa-fake-/);
    expect(JSON.stringify(wallet)).not.toMatch(/^S/);
  });

  it('reuses externalId for idempotent broadcast', async () => {
    const client = new FakeDfnsClient();
    const wallet = await client.createWallet({
      network: 'StellarTestnet',
      name: 'hot',
      tags: [],
    });
    const first = await client.signAndBroadcast({
      walletId: wallet.id,
      transactionXdrHex: '00aabb',
      externalId: 'idem-1',
    });
    const second = await client.signAndBroadcast({
      walletId: wallet.id,
      transactionXdrHex: '00aabb',
      externalId: 'idem-1',
    });
    expect(second.txHash).toBe(first.txHash);
    expect(second.id).toBe(first.id);
    expect(client.broadcasts).toHaveLength(1);
  });
});
