#!/usr/bin/env node
/**
 * Author tool: mint a customer Pro license key.
 *   npm run license:generate -- --name "Jane Doe" --email jane@example.com --plan yearly
 *   npm run license:generate -- --name "Owner" --email me@example.com --plan lifetime
 *   npm run license:generate -- --email a@b.com --plan monthly   (30 days)
 * Options: --name, --email, --plan lifetime|yearly|monthly, --days N
 * The key is printed; give it to the customer (Gumroad/Polar can deliver
 * it automatically from a list of pre-generated keys, too).
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { generateLicenseKey } from '../src/lib/license.js';

const args = process.argv.slice(2);
const opt = (flag) => {
  const i = args.indexOf(flag);
  return i >= 0 ? args[i + 1] : undefined;
};

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const privatePath = opt('--private-key') || process.env.SITEPULSE_LICENSE_PRIVATE_KEY_FILE ||
  path.join(root, '.sitepulse-license-private.pem');

if (!fs.existsSync(privatePath)) {
  console.error(`Private key not found at ${privatePath}`);
  console.error('Run this once first:  npm run license:setup');
  process.exit(1);
}
const privateKeyPem = fs.readFileSync(privatePath, 'utf8');

const plan = opt('--plan') || 'yearly';
const daysMap = { monthly: 30, yearly: 365 };
const key = generateLicenseKey({
  name: opt('--name') || 'SitePulse Pro user',
  email: opt('--email') || '',
  plan,
  days: opt('--days') ? Number(opt('--days')) : daysMap[plan],
  privateKeyPem,
});

console.log('\nSitePulse Pro license key (send this to your customer):\n');
console.log(key);
console.log('');
