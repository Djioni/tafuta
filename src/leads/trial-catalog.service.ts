import { randomBytes } from 'node:crypto';
import { BadRequestException, HttpException, HttpStatus, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { parse } from 'csv-parse/sync';
import { PrismaService } from '../prisma/prisma.service';
import { CatalogService } from '../catalog/catalog.service';
import { logEvent } from '../observability/events';
import { TryCsvDto } from './try-csv.dto';
import { clientKeyFor, positiveIntFrom, tooManyRequests } from './client-key';

export const REQUIRED_COLUMNS = ['sku', 'name', 'price'] as const;
export const KNOWN_COLUMNS = [
  'sku', 'name', 'description', 'category', 'brand', 'price', 'currency',
  'imageUrl', 'productUrl', 'tags', 'inStock',
];

export interface TrialCatalog {
  tenantId: string;
  apiKey: string;
  jobId: string;
  totalRows: number;
  aiSearches: number;
}

/**
 * The self-serve door for a store that is not on Shopify.
 *
 * A visitor uploads their catalogue and, in the same request, gets a tenant
 * of their own: the CSV is indexed for meaning and the publishable key they
 * receive drives the same widget a paying merchant embeds. The store exists
 * the moment the upload lands — nothing to download, no one to email.
 *
 * Cost is bounded three ways: the tenant is on the trial plan (a fixed AI
 * search allowance), one connection can only create a few tenants an hour,
 * and the file is capped in rows and bytes before anything is created.
 */
@Injectable()
export class TrialCatalogService {
  private readonly logger = new Logger(TrialCatalogService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly catalog: CatalogService,
  ) {}

  async create(
    dto: TryCsvDto,
    file: Express.Multer.File | undefined,
    clientAddress: string,
    now = new Date(),
  ): Promise<TrialCatalog> {
    if (dto.website) {
      logEvent(this.logger, 'demo_request_rejected', { reason: 'honeypot', source: 'csv' });
      // Same shape as success so a bot learns nothing; the key opens nothing.
      return { tenantId: '', apiKey: '', jobId: '', totalRows: 0, aiSearches: 0 };
    }
    if (!file?.buffer?.length) throw new BadRequestException('Attach a CSV file.');

    // Validate before touching the database: a bad file must not leave an
    // empty tenant behind.
    const rows = this.parseAndValidate(file);

    const clientKey = clientKeyFor(this.config, clientAddress);
    const windowStart = new Date(now.getTime() - 60 * 60_000);
    const recent = await this.prisma.demoRequest.count({
      where: { clientKey, source: 'csv', createdAt: { gte: windowStart } },
    });
    const limit = positiveIntFrom(this.config, 'TRIAL_CATALOGS_PER_HOUR_PER_CLIENT', 3);
    if (recent >= limit) {
      logEvent(this.logger, 'demo_request_rejected', { reason: 'rate_limited', source: 'csv', clientKey });
      throw new HttpException(
        tooManyRequests('Too many catalogues from this connection. Please try again in an hour.'),
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    const email = dto.email.trim().toLowerCase();
    const name = dto.store?.trim() || email.split('@')[1] || 'Trial store';
    const tenant = await this.prisma.tenant.create({
      data: {
        name,
        apiKey: `sk_${randomBytes(24).toString('hex')}`,
        platform: 'csv',
        plan: 'trial',
      },
      select: { id: true, apiKey: true },
    });
    const lead = await this.prisma.demoRequest.create({
      data: { email, name: dto.store?.trim() || null, clientKey, source: 'csv', tenantId: tenant.id },
    });

    const job = await this.catalog.uploadCatalog(tenant.id, file);

    logEvent(this.logger, 'demo_requested', {
      leadId: lead.id, email, source: 'csv', tenantId: tenant.id, rows: rows.length, clientKey,
    });
    return {
      tenantId: tenant.id,
      apiKey: tenant.apiKey,
      jobId: job.jobId,
      totalRows: rows.length,
      aiSearches: 50,
    };
  }

  /** Indexing progress for the tenant that owns the job; nothing else is exposed. */
  async status(tenantId: string, jobId: string) {
    const job = await this.prisma.catalogJob.findFirst({
      where: { id: jobId, tenantId },
      select: { status: true, totalProducts: true, processed: true, errors: true, errorLog: true },
    });
    if (!job) throw new NotFoundException('Unknown indexing job');
    return job;
  }

  private parseAndValidate(file: Express.Multer.File): Record<string, string>[] {
    const maxRows = positiveIntFrom(this.config, 'TRIAL_CATALOG_MAX_ROWS', 500);

    let rows: Record<string, string>[];
    try {
      rows = parse(file.buffer.toString('utf8'), {
        columns: true,
        skip_empty_lines: true,
        trim: true,
        bom: true,
      });
    } catch (err) {
      throw new BadRequestException(`That file is not a CSV we can read: ${String((err as Error).message).split('\n')[0]}`);
    }
    if (!rows.length) throw new BadRequestException('The CSV has a header row but no products.');
    if (rows.length > maxRows) {
      throw new BadRequestException(`The trial indexes up to ${maxRows} products; this file has ${rows.length}. Send a slice, or talk to us for the full catalogue.`);
    }

    const columns = Object.keys(rows[0]);
    const missing = REQUIRED_COLUMNS.filter((c) => !columns.includes(c));
    if (missing.length) {
      throw new BadRequestException(
        `Missing column${missing.length > 1 ? 's' : ''}: ${missing.join(', ')}. ` +
        `Required: ${REQUIRED_COLUMNS.join(', ')}. Also understood: ` +
        `${KNOWN_COLUMNS.filter((c) => !(REQUIRED_COLUMNS as readonly string[]).includes(c)).join(', ')}.`,
      );
    }

    const seen = new Set<string>();
    rows.forEach((row, i) => {
      const line = i + 2; // 1-based, after the header
      if (!row.sku) throw new BadRequestException(`Line ${line} has no sku.`);
      if (!row.name) throw new BadRequestException(`Line ${line} (${row.sku}) has no name.`);
      if (row.price === '' || Number.isNaN(Number(row.price))) {
        throw new BadRequestException(`Line ${line} (${row.sku}) has a price that is not a number: "${row.price}".`);
      }
      if (seen.has(row.sku)) throw new BadRequestException(`Line ${line} repeats sku "${row.sku}".`);
      seen.add(row.sku);
    });
    return rows;
  }
}
