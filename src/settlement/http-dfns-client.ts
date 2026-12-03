import { Inject, Injectable, Logger } from '@nestjs/common';
import { DfnsApiClient } from '@dfns/sdk';
import { AsymmetricKeySigner } from '@dfns/sdk-keysigner';
import type { AppConfig } from '../config/app-config';
import { APP_CONFIG } from '../config/app-config-token';
import type {
  CreateWalletInput,
  DfnsBroadcastResult,
  DfnsClient,
  DfnsWallet,
  SignAndBroadcastInput,
} from './dfns-client';

/**
 * Live DFNS sandbox client. Requires integrations.dfns. Never logs tokens or
 * the credential private key. Production DFNS URLs are refused at config load.
 */
@Injectable()
export class HttpDfnsClient implements DfnsClient {
  private readonly logger = new Logger(HttpDfnsClient.name);
  private client: DfnsApiClient | null = null;

  constructor(@Inject(APP_CONFIG) private readonly config: AppConfig) {}

  private api(): DfnsApiClient {
    const dfns = this.config.integrations.dfns;
    if (!dfns) {
      throw new Error(
        'DFNS is not configured. Set DFNS_API_URL, DFNS_SERVICE_ACCOUNT_TOKEN, DFNS_CRED_ID, DFNS_PRIVATE_KEY, and DFNS_ORG_ID.',
      );
    }
    if (!this.client) {
      const signer = new AsymmetricKeySigner({
        credId: dfns.credentialId,
        privateKey: dfns.privateKey.reveal(),
      });
      this.client = new DfnsApiClient({
        baseUrl: dfns.apiUrl,
        orgId: dfns.orgId,
        authToken: dfns.serviceAccountToken.reveal(),
        signer,
      });
      this.logger.log(`DFNS client ready for ${dfns.apiUrl}`);
    }
    return this.client;
  }

  async createWallet(input: CreateWalletInput): Promise<DfnsWallet> {
    const created = await this.api().wallets.createWallet({
      body: {
        network: input.network,
        name: input.name,
        tags: input.tags,
      },
    });
    return mapWallet(created);
  }

  async getWallet(walletId: string): Promise<DfnsWallet> {
    const wallet = await this.api().wallets.getWallet({ walletId });
    return mapWallet(wallet);
  }

  async signAndBroadcast(
    input: SignAndBroadcastInput,
  ): Promise<DfnsBroadcastResult> {
    const hex = input.transactionXdrHex.startsWith('0x')
      ? input.transactionXdrHex
      : `0x${input.transactionXdrHex}`;
    const result = await this.api().wallets.signAndBroadcastTransaction({
      walletId: input.walletId,
      body: {
        kind: 'Transaction',
        transaction: hex,
        externalId: input.externalId,
      },
    });
    return {
      id: String(result.id),
      status: String(result.status),
      txHash: extractTxHash(result),
    };
  }
}

function mapWallet(raw: {
  id: string;
  network: string;
  address?: string | null;
  name?: string | null;
  tags?: string[] | null;
}): DfnsWallet {
  if (!raw.address) {
    throw new Error(`DFNS wallet ${raw.id} has no Stellar address`);
  }
  if (raw.network !== 'StellarTestnet' && raw.network !== 'Stellar') {
    throw new Error(`unexpected DFNS network ${raw.network}`);
  }
  return {
    id: raw.id,
    network: raw.network,
    address: raw.address,
    name: raw.name ?? null,
    tags: raw.tags ? [...raw.tags] : [],
  };
}

function extractTxHash(result: {
  txHash?: string | null;
  transactionHash?: string | null;
}): string | null {
  if (typeof result.txHash === 'string' && result.txHash.length > 0) {
    return result.txHash;
  }
  if (
    typeof result.transactionHash === 'string' &&
    result.transactionHash.length > 0
  ) {
    return result.transactionHash;
  }
  return null;
}
