import type { AcceptedAsset } from '../config/app-config';
import type { StellarTomlConfig } from '../config/integrations-config';

export type StellarTomlInput = {
  passphrase: string;
  horizonUrl: string;
  acceptedAssets: AcceptedAsset[];
  toml: StellarTomlConfig;
};

function quote(value: string): string {
  return `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

/**
 * Renders a SEP-1 stellar.toml from validated config only. No request data
 * reaches this output. It lists accounts and assets the service watches; it
 * does not advertise SEP-6, SEP-10, SEP-24 or SEP-31 endpoints because this
 * service does not run them.
 */
export function renderStellarToml(input: StellarTomlInput): string {
  const lines: string[] = [
    `NETWORK_PASSPHRASE=${quote(input.passphrase)}`,
    `HORIZON_URL=${quote(input.horizonUrl)}`,
    `SIGNING_KEY=${quote(input.toml.signingKey)}`,
  ];
  const accounts = [input.toml.signingKey, ...input.toml.accounts].filter(
    (account, index, all) => all.indexOf(account) === index,
  );
  lines.push(`ACCOUNTS=[${accounts.map(quote).join(', ')}]`);

  const documentation: string[] = [];
  if (input.toml.orgName)
    documentation.push(`ORG_NAME=${quote(input.toml.orgName)}`);
  if (input.toml.orgUrl)
    documentation.push(`ORG_URL=${quote(input.toml.orgUrl)}`);
  if (input.toml.orgOfficialEmail) {
    documentation.push(
      `ORG_OFFICIAL_EMAIL=${quote(input.toml.orgOfficialEmail)}`,
    );
  }
  if (documentation.length > 0) {
    lines.push('', '[DOCUMENTATION]', ...documentation);
  }

  for (const asset of input.acceptedAssets) {
    if (asset.issuer === null) continue;
    lines.push(
      '',
      '[[CURRENCIES]]',
      `code=${quote(asset.code)}`,
      `issuer=${quote(asset.issuer)}`,
      ...(asset.code === 'USDC'
        ? [
            'is_asset_anchored=true',
            'anchor_asset_type="fiat"',
            'anchor_asset="USD"',
          ]
        : []),
      'desc="Accepted for payment by this service. Issued by a third party, not by this organisation."',
    );
  }
  return `${lines.join('\n')}\n`;
}
