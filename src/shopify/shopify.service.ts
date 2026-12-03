import { Injectable, Logger, BadRequestException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../prisma/prisma.service';
import { EmbeddingService } from '../catalog/embedding.service';
import { mapBulkJsonl } from './shopify.mapper';
import { CatalogRow } from './shopify.types';
import { normaliseAdminDomain } from './shop-domain';

// Shopify ships a new API version quarterly; pin it so a release cannot change
// response shapes underneath a running sync.
const DEFAULT_API_VERSION = '2026-07';
const DEFAULT_POLL_INTERVAL_MS = 2000;
const MAX_POLLS = 150; // ~5 minutes

const BULK_PRODUCTS_QUERY = `
{
  products {
    edges {
      node {
        id
        title
        description
        productType
        vendor
        handle
        onlineStoreUrl
        status
        tags
        featuredMedia { preview { image { url } } }
        variants {
          edges {
            node {
              id
              sku
              title
              price
              availableForSale
              inventoryQuantity
            }
          }
        }
      }
    }
  }
}`;

@Injectable()
export class ShopifyService {
  private readonly logger = new Logger(ShopifyService.name);
  private readonly apiVersion: string;
  private readonly pollIntervalMs: number;

  constructor(
    private config: ConfigService,
    private prisma: PrismaService,
    private embedding: EmbeddingService,
  ) {
    this.apiVersion = this.config.get('SHOPIFY_API_VERSION') || DEFAULT_API_VERSION;
    this.pollIntervalMs = Number(this.config.get('SHOPIFY_POLL_INTERVAL_MS')) || DEFAULT_POLL_INTERVAL_MS;
  }

  /**
   * Pulls the store's catalog and feeds it through the existing ingestion
   * pipeline. Deliberately reuses the JSON path of processJobFromBuffer rather
   * than duplicating batching, embedding and upsert logic — a Shopify sync is
   * the same job as a file upload with a different source.
   */
  async startSync(tenantId: string, shopDomain: string, accessToken: string) {
    const shop = normaliseAdminDomain(shopDomain);
    const fileName = `shopify-sync-${Date.now()}.json`;

    const job = await this.prisma.catalogJob.create({
      data: { tenantId, fileName, gcsPath: `shopify://${shop}` },
    });

    // Run in the background exactly as the upload path does, so the caller gets
    // a job id immediately instead of holding a request open for minutes.
    this.runSync(job.id, shop, accessToken, fileName).catch((err) => {
      this.logger.error(`Shopify sync ${job.id} failed: ${err.message}`);
      return this.prisma.catalogJob.update({
        where: { id: job.id },
        data: { status: 'failed', errorLog: { message: String(err.message) } },
      });
    });

    return { jobId: job.id, status: 'pending', shop };
  }

  private async runSync(jobId: string, shop: string, accessToken: string, fileName: string) {
    const rows = await this.fetchCatalog(shop, accessToken);
    this.logger.log(`Shopify sync ${jobId}: ${rows.length} variants from ${shop}`);
    const buffer = Buffer.from(JSON.stringify(rows));
    await this.embedding.processJobFromBuffer(jobId, buffer, fileName);
  }

  async fetchCatalog(shopDomain: string, accessToken: string): Promise<CatalogRow[]> {
    const shop = normaliseAdminDomain(shopDomain);
    const currency = await this.fetchCurrency(shop, accessToken);
    const url = await this.runBulkQuery(shop, accessToken);
    if (!url) return []; // a store with no products completes with a null url

    const jsonl = await fetch(url).then((r) => r.text());
    return mapBulkJsonl(jsonl, shop, currency);
  }

  private async fetchCurrency(shop: string, accessToken: string): Promise<string> {
    const data = await this.graphql(shop, accessToken, '{ shop { currencyCode } }');
    return data?.shop?.currencyCode || 'EUR';
  }

  private async runBulkQuery(shop: string, accessToken: string): Promise<string | null> {
    const start = await this.graphql(shop, accessToken, `
      mutation {
        bulkOperationRunQuery(query: """${BULK_PRODUCTS_QUERY}""") {
          bulkOperation { id status }
          userErrors { field message }
        }
      }`);

    const errors = start?.bulkOperationRunQuery?.userErrors ?? [];
    if (errors.length) {
      throw new BadRequestException(`Shopify rejected the bulk query: ${errors.map((e: { message: string }) => e.message).join('; ')}`);
    }

    const id = start?.bulkOperationRunQuery?.bulkOperation?.id;
    if (!id) throw new BadRequestException('Shopify did not return a bulk operation id');

    for (let attempt = 0; attempt < MAX_POLLS; attempt++) {
      await new Promise((r) => setTimeout(r, this.pollIntervalMs));

      const polled = await this.graphql(shop, accessToken,
        `{ bulkOperation(id: "${id}") { status objectCount url errorCode } }`);
      const op = polled?.bulkOperation;
      if (!op) throw new Error(`Bulk operation ${id} disappeared`);

      if (op.status === 'COMPLETED') return op.url ?? null;
      if (op.status === 'FAILED' || op.status === 'CANCELED') {
        throw new Error(`Bulk operation ${op.status}: ${op.errorCode ?? 'no error code'}`);
      }
    }

    throw new Error(`Bulk operation ${id} did not finish within ${(MAX_POLLS * this.pollIntervalMs) / 1000}s`);
  }

  private async graphql(shop: string, accessToken: string, query: string): Promise<any> {
    const response = await fetch(`https://${shop}/admin/api/${this.apiVersion}/graphql.json`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Shopify-Access-Token': accessToken,
      },
      body: JSON.stringify({ query }),
    });

    if (!response.ok) {
      const body = await response.text();
      throw new BadRequestException(
        `Shopify API ${response.status}: ${body.slice(0, 200)}`,
      );
    }

    const payload = await response.json();
    if (payload.errors?.length) {
      throw new BadRequestException(`Shopify GraphQL error: ${payload.errors.map((e: any) => e.message).join('; ')}`);
    }
    return payload.data;
  }

}
