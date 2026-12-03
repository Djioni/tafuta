import { IsOptional, IsString, IsObject } from 'class-validator';
import { Prisma } from '@prisma/client';

export class UpdateTenantDto {
  @IsOptional() @IsString() baseProductUrl?: string;
  /** Shopify storefront domain. Setting it routes this tenant's searches
   *  through Storefront MCP instead of the indexed catalog. */
  @IsOptional() @IsString() shopDomain?: string;
  @IsOptional() @IsString() platform?: string;
  @IsOptional() @IsString() bgColor?: string;
  @IsOptional() @IsObject() settings?: Prisma.InputJsonValue;
}
