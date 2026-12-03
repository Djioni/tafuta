/**
 * Re-points every installed shop's webhook subscriptions from the old API
 * host to the new one. Needed once at the Azure → Hetzner cutover because
 * WebhookRegistrar only runs at install time.
 *
 * Runs inside the app so TokenService can refresh the hourly-rotating
 * offline tokens:
 *   docker compose exec api node dist/scripts/reregister-webhooks.js <old-host> <new-host> [--apply]
 * Without --apply it only prints the plan.
 */
import { NestFactory } from '@nestjs/core';
import { ConfigService } from '@nestjs/config';
import { AppModule } from '../app.module';
import { PrismaService } from '../prisma/prisma.service';
import { TokenService } from '../shopify-oauth/token.service';
import { planRehost, WebhookSubscription } from './webhook-rehost';

const LIST = `query { webhookSubscriptions(first: 50) { nodes { id topic endpoint { __typename ... on WebhookHttpEndpoint { callbackUrl } } } } }`;
const UPDATE = `mutation Update($id: ID!, $sub: WebhookSubscriptionInput!) {
  webhookSubscriptionUpdate(id: $id, webhookSubscription: $sub) { userErrors { field message } }
}`;

async function graphql(shop: string, token: string, apiVersion: string, query: string, variables: Record<string, unknown> = {}) {
  const res = await fetch(`https://${shop}/admin/api/${apiVersion}/graphql.json`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Shopify-Access-Token': token },
    body: JSON.stringify({ query, variables }),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${(await res.text()).slice(0, 150)}`);
  const payload = await res.json();
  if (payload.errors?.length) throw new Error(payload.errors.map((e: { message: string }) => e.message).join('; '));
  return payload.data;
}

async function main() {
  const [oldHost, newHost, flag] = process.argv.slice(2);
  if (!oldHost || !newHost) {
    console.error('usage: reregister-webhooks <old-host> <new-host> [--apply]');
    process.exit(2);
  }
  const apply = flag === '--apply';
  const app = await NestFactory.createApplicationContext(AppModule, { logger: ['error', 'warn'] });
  const prisma = app.get(PrismaService);
  const tokens = app.get(TokenService);
  const apiVersion = app.get(ConfigService).get<string>('SHOPIFY_API_VERSION') || '2026-07';

  const shops = await prisma.tenant.findMany({
    where: { platform: 'shopify', installedAt: { not: null }, shopDomain: { not: null } },
    select: { shopDomain: true },
  });
  console.log(`${shops.length} installed shop(s); mode=${apply ? 'APPLY' : 'plan only'}`);

  let failures = 0;
  for (const { shopDomain } of shops) {
    const shop = shopDomain as string;
    try {
      const token = await tokens.accessTokenFor(shop);
      const data = await graphql(shop, token, apiVersion, LIST);
      const subs: WebhookSubscription[] = data.webhookSubscriptions.nodes
        .filter((n: any) => n.endpoint?.__typename === 'WebhookHttpEndpoint')
        .map((n: any) => ({ id: n.id, topic: n.topic, callbackUrl: n.endpoint.callbackUrl }));
      const changes = planRehost(subs, oldHost, newHost);
      console.log(`${shop}: ${subs.length} subscription(s), ${changes.length} to move`);
      for (const c of changes) {
        if (!apply) { console.log(`  plan  ${c.topic}: ${c.from} -> ${c.to}`); continue; }
        const r = await graphql(shop, token, apiVersion, UPDATE, { id: c.id, sub: { callbackUrl: c.to } });
        const errs = r.webhookSubscriptionUpdate.userErrors ?? [];
        if (errs.length) { failures++; console.log(`  FAIL  ${c.topic}: ${errs.map((e: any) => e.message).join('; ')}`); }
        else console.log(`  moved ${c.topic} -> ${c.to}`);
      }
    } catch (err) {
      failures++;
      console.log(`${shop}: ERROR ${String((err as Error).message).split('\n')[0]}`);
    }
  }
  await app.close();
  process.exit(failures ? 1 : 0);
}

main();
