import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { PineconeService } from '../pinecone/pinecone.service';
import { parse } from 'csv-parse/sync';

@Injectable()
export class EmbeddingService {
  private readonly logger = new Logger(EmbeddingService.name);
  // The hosted embedding model rejects requests with more than 96 inputs, and
  // one batch is embedded in a single call — so this must stay at or below 96.
  private readonly BATCH_SIZE = 96;

  constructor(
    private prisma: PrismaService,
    private pinecone: PineconeService,
  ) {}

  async processJobFromBuffer(jobId: string, buffer: Buffer, fileName: string) {
    const job = await this.prisma.catalogJob.findUnique({ where: { id: jobId } });
    if (!job) throw new Error(`Job ${jobId} not found`);
    return this.processJobInternal(jobId, job.tenantId, buffer, fileName);
  }

  private async processJobInternal(jobId: string, tenantId: string, buffer: Buffer, fileName: string) {
    await this.prisma.catalogJob.update({
      where: { id: jobId },
      data: { status: 'processing' },
    });

    try {
      const products = this.parseFile(buffer, fileName);

      await this.prisma.catalogJob.update({
        where: { id: jobId },
        data: { totalProducts: products.length },
      });

      let processed = 0;
      let errors = 0;

      for (let i = 0; i < products.length; i += this.BATCH_SIZE) {
        const batch = products.slice(i, i + this.BATCH_SIZE);
        try {
          await this.processBatch(tenantId, batch);
          processed += batch.length;
        } catch (err) {
          errors += batch.length;
          this.logger.error(`Batch error for job ${jobId}:`, err);
        }

        await this.prisma.catalogJob.update({
          where: { id: jobId },
          data: { processed, errors },
        });
      }

      await this.prisma.catalogJob.update({
        where: { id: jobId },
        data: { status: 'completed', completedAt: new Date() },
      });
    } catch (err) {
      this.logger.error(`Job ${jobId} failed:`, err);
      await this.prisma.catalogJob.update({
        where: { id: jobId },
        data: { status: 'failed', errorLog: { message: String(err) } },
      });
    }
  }

  private parseFile(buffer: Buffer, fileName: string): Record<string, string>[] {
    if (fileName.endsWith('.json')) {
      return JSON.parse(buffer.toString());
    }
    return parse(buffer.toString(), { columns: true, skip_empty_lines: true });
  }

  private async processBatch(tenantId: string, rows: Record<string, string>[]) {
    const texts = rows.map(
      (r) => `${r.name} ${r.description || ''} ${r.category || ''} ${r.brand || ''}`.trim(),
    );

    const embeddings = await this.pinecone.embedPassages(texts);

    const vectors = embeddings.map((values, idx) => {
      const row = rows[idx];
      return {
        id: `${tenantId}_${row.sku}`,
        values,
        metadata: {
          sku: row.sku,
          name: row.name,
          category: row.category || '',
          brand: row.brand || '',
          price: parseFloat(row.price) || 0,
          inStock: typeof row.inStock === 'boolean' ? row.inStock : row.inStock !== 'false',
          tags: Array.isArray(row.tags) ? row.tags : row.tags ? String(row.tags).split(',').map((t: string) => t.trim()) : [],
        },
      };
    });

    await this.pinecone.upsert(tenantId, vectors);

    for (let i = 0; i < rows.length; i++) {
      const row = rows[i];
      await this.prisma.product.upsert({
        where: { tenantId_sku: { tenantId, sku: row.sku } },
        create: {
          tenantId,
          sku: row.sku,
          name: row.name,
          description: row.description || null,
          category: row.category || null,
          brand: row.brand || null,
          price: parseFloat(row.price) || 0,
          currency: row.currency || 'EUR',
          imageUrl: row.imageUrl || null,
          productUrl: row.productUrl || null,
          inStock: typeof row.inStock === 'boolean' ? row.inStock : row.inStock !== 'false',
          tags: Array.isArray(row.tags) ? row.tags : row.tags ? String(row.tags).split(',').map((t: string) => t.trim()) : [],
          pineconeId: vectors[i].id,
        },
        update: {
          name: row.name,
          description: row.description || null,
          category: row.category || null,
          brand: row.brand || null,
          price: parseFloat(row.price) || 0,
          imageUrl: row.imageUrl || null,
          productUrl: row.productUrl || null,
          inStock: typeof row.inStock === 'boolean' ? row.inStock : row.inStock !== 'false',
          tags: Array.isArray(row.tags) ? row.tags : row.tags ? String(row.tags).split(',').map((t: string) => t.trim()) : [],
          pineconeId: vectors[i].id,
        },
      });
    }
  }
}
