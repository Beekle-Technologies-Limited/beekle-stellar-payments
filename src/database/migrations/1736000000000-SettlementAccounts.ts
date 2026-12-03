import { MigrationInterface, QueryRunner } from 'typeorm';

export class SettlementAccounts1736000000000 implements MigrationInterface {
  name = 'SettlementAccounts1736000000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE settlement_accounts (
        id CHAR(36) NOT NULL,
        network VARCHAR(16) NOT NULL,
        role VARCHAR(24) NOT NULL,
        public_key CHAR(56) NOT NULL,
        dfns_wallet_id VARCHAR(64) NOT NULL,
        merchant_id CHAR(36) NULL,
        asset_code VARCHAR(12) NOT NULL,
        asset_issuer CHAR(56) NULL,
        trustline_ready TINYINT(1) NOT NULL DEFAULT 0,
        friendbot_tx CHAR(64) NULL,
        trustline_tx CHAR(64) NULL,
        status VARCHAR(24) NOT NULL DEFAULT 'active',
        created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
        updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
        PRIMARY KEY (id),
        UNIQUE KEY uq_settlement_public_key (network, public_key),
        UNIQUE KEY uq_settlement_dfns_wallet (dfns_wallet_id),
        UNIQUE KEY uq_settlement_treasury_role (network, role, merchant_id),
        KEY ix_settlement_merchant (merchant_id)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);
    await queryRunner.query(`
      CREATE TABLE settlement_transfers (
        id CHAR(36) NOT NULL,
        idempotency_key VARCHAR(128) NOT NULL,
        from_account_id CHAR(36) NOT NULL,
        from_public_key CHAR(56) NOT NULL,
        to_public_key CHAR(56) NOT NULL,
        amount DECIMAL(20,7) NOT NULL,
        asset_code VARCHAR(12) NOT NULL,
        asset_issuer CHAR(56) NULL,
        memo VARCHAR(28) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
        memo_type VARCHAR(16) NOT NULL,
        beekle_reference VARCHAR(128) NULL,
        status VARCHAR(32) NOT NULL,
        attempt_count INT NOT NULL DEFAULT 0,
        dfns_transfer_id VARCHAR(64) NULL,
        transaction_hash CHAR(64) NULL,
        last_error VARCHAR(500) NULL,
        merchant_id CHAR(36) NULL,
        created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
        updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
        PRIMARY KEY (id),
        UNIQUE KEY uq_settlement_transfer_idempotency (from_account_id, idempotency_key),
        KEY ix_settlement_transfer_status (status),
        KEY ix_settlement_transfer_memo (memo),
        CONSTRAINT fk_settlement_transfer_account FOREIGN KEY (from_account_id) REFERENCES settlement_accounts (id)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);
    await queryRunner.query(`
      CREATE TABLE reconciliation_runs (
        id CHAR(36) NOT NULL,
        network VARCHAR(16) NOT NULL,
        account_id CHAR(56) NOT NULL,
        on_chain_balance DECIMAL(20,7) NOT NULL,
        internal_available DECIMAL(20,7) NOT NULL,
        internal_pending DECIMAL(20,7) NOT NULL,
        internal_total DECIMAL(20,7) NOT NULL,
        difference DECIMAL(20,7) NOT NULL,
        status VARCHAR(24) NOT NULL,
        finding_count INT NOT NULL DEFAULT 0,
        report JSON NULL,
        created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
        PRIMARY KEY (id),
        KEY ix_recon_runs_account (network, account_id, created_at)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE reconciliation_runs`);
    await queryRunner.query(`DROP TABLE settlement_transfers`);
    await queryRunner.query(`DROP TABLE settlement_accounts`);
  }
}
