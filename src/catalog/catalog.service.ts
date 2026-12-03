import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { EmbeddingService } from './embedding.service';
import { PineconeService } from '../pinecone/pinecone.service';

@Injectable()
export class CatalogService {
  constructor(
    private prisma: PrismaService,
    private embedding: EmbeddingService,
    private pinecone: PineconeService,
  ) {}

  async uploadCatalog(tenantId: string, file: Express.Multer.File) {
    const timestamp = Date.now();
    const fileName = `${timestamp}_${file.originalname}`;

    // Catalogs are processed straight from the upload buffer; nothing is kept
    // in object storage, so gcsPath only records where the job came from.
    const gcsPath = `upload://${fileName}`;

    const job = await this.prisma.catalogJob.create({
      data: { tenantId, fileName, gcsPath },
    });

    this.embedding.processJobFromBuffer(job.id, file.buffer, fileName).catch((err) => {
      console.error(`Background job ${job.id} failed:`, err);
    });

    return { jobId: job.id, status: 'pending' };
  }

  async getJobStatus(tenantId: string, jobId: string) {
    return this.prisma.catalogJob.findFirst({
      where: { id: jobId, tenantId },
    });
  }

  async listProducts(tenantId: string, page: number = 1, limit: number = 20) {
    const skip = (page - 1) * limit;
    const [products, total] = await Promise.all([
      this.prisma.product.findMany({
        where: { tenantId },
        skip,
        take: limit,
        orderBy: { createdAt: 'desc' },
      }),
      this.prisma.product.count({ where: { tenantId } }),
    ]);
    return { products, total, page };
  }

  async deleteProduct(tenantId: string, sku: string) {
    const product = await this.prisma.product.findUnique({
      where: { tenantId_sku: { tenantId, sku } },
    });
    if (!product) return { success: false };

    if (product.pineconeId) {
      await this.pinecone.deleteByIds(tenantId, [product.pineconeId]);
    }
    await this.prisma.product.delete({
      where: { tenantId_sku: { tenantId, sku } },
    });
    return { success: true };
  }
}
