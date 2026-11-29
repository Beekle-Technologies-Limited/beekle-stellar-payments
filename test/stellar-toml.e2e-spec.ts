import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/main';
import { HORIZON_CLIENT } from '../src/stellar/horizon-client';
import { randomTestKeypair } from '../src/testing/random-keypair';
import { FakeHorizon } from './fake-horizon';

async function boot(): Promise<INestApplication> {
  const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(HORIZON_CLIENT)
    .useValue(new FakeHorizon())
    .compile();
  const app = moduleRef.createNestApplication({ bodyParser: false });
  configureApp(app);
  await app.init();
  return app;
}

describe('/.well-known/stellar.toml', () => {
  const tomlKeys = [
    'STELLAR_TOML_SIGNING_KEY',
    'STELLAR_TOML_ACCOUNTS',
    'STELLAR_TOML_ORG_NAME',
    'STELLAR_TOML_ORG_URL',
  ];

  afterEach(() => {
    for (const key of tomlKeys) delete process.env[key];
  });

  it('returns 404 while no signing key is configured', async () => {
    const app = await boot();
    try {
      await request(app.getHttpServer())
        .get('/.well-known/stellar.toml')
        .expect(404);
    } finally {
      await app.close();
    }
  });

  it('serves SEP-1 text with cross-origin headers', async () => {
    const signingKey = randomTestKeypair().publicKey;
    const extra = randomTestKeypair().publicKey;
    process.env.STELLAR_TOML_SIGNING_KEY = signingKey;
    process.env.STELLAR_TOML_ACCOUNTS = extra;
    process.env.STELLAR_TOML_ORG_NAME = 'Beekle Technologies Limited';
    process.env.STELLAR_TOML_ORG_URL = 'https://beekle.io';
    const app = await boot();
    try {
      const response = await request(app.getHttpServer())
        .get('/.well-known/stellar.toml')
        .set('Origin', 'https://wallet.example')
        .expect(200);
      expect(response.headers['content-type']).toBe(
        'text/plain; charset=utf-8',
      );
      expect(response.headers['access-control-allow-origin']).toBe('*');
      expect(response.headers['cross-origin-resource-policy']).toBe(
        'cross-origin',
      );
      expect(response.text).toContain(
        'NETWORK_PASSPHRASE="Test SDF Network ; September 2015"',
      );
      expect(response.text).toContain(`SIGNING_KEY="${signingKey}"`);
      expect(response.text).toContain(`"${extra}"`);
      expect(response.text).toContain('ORG_NAME="Beekle Technologies Limited"');
      expect(response.text).not.toMatch(/S[A-Z2-7]{55}/);
    } finally {
      await app.close();
    }
  });

  it('keeps the default cross-origin policy on other routes', async () => {
    const app = await boot();
    try {
      const response = await request(app.getHttpServer()).get('/health');
      expect(response.headers['cross-origin-resource-policy']).toBe(
        'same-origin',
      );
      expect(response.headers['access-control-allow-origin']).toBeUndefined();
    } finally {
      await app.close();
    }
  });
});
