/**
 * Custody signing boundary. The application never holds a Stellar secret seed
 * for treasury or settlement accounts. DFNS (sandbox) creates wallets and
 * signs/broadcasts XDR. Tests inject a fake that never calls the network.
 */

export const DFNS_CLIENT = Symbol('DFNS_CLIENT');

export type DfnsNetwork = 'StellarTestnet' | 'Stellar';

export type DfnsWallet = {
  id: string;
  network: DfnsNetwork;
  address: string;
  name: string | null;
  tags: string[];
};

export type DfnsBroadcastResult = {
  id: string;
  status: string;
  txHash: string | null;
};

export type CreateWalletInput = {
  network: DfnsNetwork;
  name: string;
  tags: string[];
};

export type SignAndBroadcastInput = {
  walletId: string;
  /** Unsigned Stellar transaction envelope as hex, optionally 0x-prefixed. */
  transactionXdrHex: string;
  /** Outbound idempotency key; DFNS treats externalId as idempotent. */
  externalId: string;
};

export interface DfnsClient {
  createWallet(input: CreateWalletInput): Promise<DfnsWallet>;
  getWallet(walletId: string): Promise<DfnsWallet>;
  signAndBroadcast(input: SignAndBroadcastInput): Promise<DfnsBroadcastResult>;
}
