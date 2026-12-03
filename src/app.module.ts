import { Global, Module, OnModuleInit } from '@nestjs/common';
import { Inject } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { AdminService } from './admin/admin.service';
import {
  AdminController,
  CheckoutController,
  DemoPageController,
  HealthController,
  IntentsController,
  MerchantsController,
} from './api/controllers';
import { StellarTomlController } from './stellar-toml/stellar-toml.controller';
import { AdminGuard, MerchantAuthGuard } from './api/guards';
import { AuditService } from './audit/audit.service';
import { CLOCK, SystemClock } from './common/clock';
import type { AppConfig } from './config/app-config';
import { APP_CONFIG } from './config/app-config-token';
import { loadConfig } from './config/app-config';
import { ENTITIES } from './database/entities';
import { nestTypeOrmOptions } from './database/typeorm-options';
import { DemoReceiverService } from './demo/demo-receiver.service';
import {
  FriendbotReceiverPreparer,
  RECEIVER_PREPARER,
} from './demo/friendbot-receiver';
import { IntentService } from './intents/intent.service';
import { LedgerService } from './ledger/ledger.service';
import { MerchantService } from './merchants/merchant.service';
import { ExpiryService } from './observer/expiry.service';
import { ObserverService } from './observer/observer.service';
import { ReconciliationService } from './observer/reconciliation.service';
import { PaymentProcessor } from './payments/payment-processor.service';
import { DailyReconciliationService } from './settlement/daily-reconciliation.service';
import { DFNS_CLIENT } from './settlement/dfns-client';
import { FakeDfnsClient } from './settlement/fake-dfns-client';
import { HttpDfnsClient } from './settlement/http-dfns-client';
import { SettlementAccountService } from './settlement/settlement-account.service';
import { SettlementPaymentService } from './settlement/settlement-payment.service';
import { HORIZON_CLIENT } from './stellar/horizon-client';
import { SdkHorizonClient } from './stellar/sdk-horizon-client';
import { WebhookService } from './webhooks/webhook.service';

class DatabaseInit implements OnModuleInit {
  constructor(
    private readonly dataSource: DataSource,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  async onModuleInit(): Promise<void> {
    if (this.config.migrateOnBoot) {
      await this.dataSource.runMigrations();
    }
  }
}

@Global()
@Module({
  providers: [
    {
      provide: APP_CONFIG,
      useFactory: () => loadConfig(),
    },
  ],
  exports: [APP_CONFIG],
})
export class AppConfigModule {}

@Module({
  imports: [
    AppConfigModule,
    TypeOrmModule.forRootAsync({
      imports: [AppConfigModule],
      inject: [APP_CONFIG],
      useFactory: (config: AppConfig) => nestTypeOrmOptions(config),
    }),
    TypeOrmModule.forFeature(ENTITIES),
  ],
  controllers: [
    HealthController,
    StellarTomlController,
    DemoPageController,
    MerchantsController,
    IntentsController,
    CheckoutController,
    AdminController,
  ],
  providers: [
    { provide: CLOCK, useClass: SystemClock },
    { provide: HORIZON_CLIENT, useClass: SdkHorizonClient },
    DatabaseInit,
    LedgerService,
    AuditService,
    WebhookService,
    PaymentProcessor,
    MerchantService,
    IntentService,
    DemoReceiverService,
    { provide: RECEIVER_PREPARER, useClass: FriendbotReceiverPreparer },
    ObserverService,
    ExpiryService,
    ReconciliationService,
    AdminService,
    SettlementAccountService,
    SettlementPaymentService,
    DailyReconciliationService,
    HttpDfnsClient,
    FakeDfnsClient,
    {
      provide: DFNS_CLIENT,
      inject: [APP_CONFIG, HttpDfnsClient, FakeDfnsClient],
      useFactory: (
        config: AppConfig,
        http: HttpDfnsClient,
        fake: FakeDfnsClient,
      ) => {
        if (config.integrations.dfns) return http;
        if (process.env.SETTLEMENT_DFNS_MODE === 'fake') return fake;
        return http;
      },
    },
    MerchantAuthGuard,
    AdminGuard,
  ],
})
export class AppModule {}
