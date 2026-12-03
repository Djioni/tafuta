import { Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { normaliseStorefrontDomain } from '../shopify/shop-domain';

@Injectable()
export class TenantService {
  constructor(private prisma: PrismaService) {}

  async findByApiKey(apiKey: string) {
    return this.prisma.tenant.findUnique({ where: { apiKey } });
  }

  async findById(id: string) {
    const tenant = await this.prisma.tenant.findUnique({ where: { id } });
    if (!tenant) throw new NotFoundException('Tenant not found');
    return tenant;
  }

  async getConfig(tenantId: string) {
    const tenant = await this.findById(tenantId);
    return {
      apiKey: tenant.apiKey,
      baseProductUrl: tenant.baseProductUrl,
      shopDomain: tenant.shopDomain,
      searchSource: tenant.shopDomain ? 'shopify-mcp' : 'indexed',
      platform: tenant.platform,
      bgColor: tenant.bgColor,
      settings: tenant.settings,
    };
  }

  async updateConfig(tenantId: string, data: {
    baseProductUrl?: string;
    shopDomain?: string;
    platform?: string;
    bgColor?: string;
    settings?: Prisma.InputJsonValue;
  }) {
    // Normalised on the way in so a merchant can paste any form of their URL,
    // and so an internal host can never be stored and later used as a target.
    const shopDomain = data.shopDomain
      ? normaliseStorefrontDomain(data.shopDomain)
      : data.shopDomain;

    return this.prisma.tenant.update({
      where: { id: tenantId },
      data: { ...data, ...(data.shopDomain !== undefined ? { shopDomain } : {}) },
    });
  }
}
