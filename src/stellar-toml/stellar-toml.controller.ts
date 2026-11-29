import {
  Controller,
  Get,
  Inject,
  NotFoundException,
  Res,
} from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import type { Response } from 'express';
import type { AppConfig } from '../config/app-config';
import { APP_CONFIG } from '../config/app-config-token';
import { renderStellarToml } from './render-stellar-toml';

/**
 * SEP-1 discovery file. Wallets fetch it cross-origin, so it is served with
 * `Access-Control-Allow-Origin: *` and a cross-origin resource policy, as
 * text/plain. Returns 404 until STELLAR_TOML_SIGNING_KEY is configured.
 */
@ApiExcludeController()
@Controller('.well-known')
export class StellarTomlController {
  constructor(@Inject(APP_CONFIG) private readonly config: AppConfig) {}

  @Get('stellar.toml')
  stellarToml(@Res() response: Response): void {
    const toml = this.config.integrations.stellarToml;
    if (!toml) {
      throw new NotFoundException('stellar.toml is not configured');
    }
    const body = renderStellarToml({
      passphrase: this.config.stellar.passphrase,
      horizonUrl: this.config.stellar.horizonUrl,
      acceptedAssets: this.config.stellar.acceptedAssets,
      toml,
    });
    response
      .status(200)
      .set({
        'Content-Type': 'text/plain; charset=utf-8',
        'Access-Control-Allow-Origin': '*',
        'Cross-Origin-Resource-Policy': 'cross-origin',
        'Cache-Control': 'public, max-age=300',
      })
      .send(body);
  }
}
