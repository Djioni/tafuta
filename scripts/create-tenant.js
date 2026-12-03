#!/usr/bin/env node
/**
 * Create a tenant on a self-hosted Tafuta instance and print its credentials.
 *
 *   docker compose exec api node scripts/create-tenant.js "My Store" [plan]
 *
 * plan defaults to "enterprise" (no AI search cap): on your own server you pay
 * your own model bills, so the hosted plans' allowances do not apply.
 */
const { randomBytes } = require('node:crypto');
const { PrismaClient } = require('@prisma/client');

const PLANS = ['trial', 'starter', 'growth', 'pro', 'enterprise'];

async function main() {
  const name = (process.argv[2] || '').trim();
  const plan = (process.argv[3] || 'enterprise').trim();
  if (!name) {
    console.error('Usage: node scripts/create-tenant.js "<store name>" [plan]');
    process.exit(1);
  }
  if (!PLANS.includes(plan)) {
    console.error(`Unknown plan "${plan}". Use one of: ${PLANS.join(', ')}`);
    process.exit(1);
  }

  const prisma = new PrismaClient();
  try {
    const tenant = await prisma.tenant.create({
      data: { name, plan, platform: 'csv', apiKey: `sk_${randomBytes(24).toString('hex')}` },
    });
    console.log(JSON.stringify({ tenantId: tenant.id, apiKey: tenant.apiKey, plan: tenant.plan }, null, 2));
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
