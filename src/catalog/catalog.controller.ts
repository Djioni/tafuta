import {
  Controller, Post, Get, Delete, Param, Query, Req,
  UseGuards, UseInterceptors, UploadedFile,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { CatalogService } from './catalog.service';
import { TenantGuard } from '../tenant/tenant.guard';
import { CatalogQueryDto } from './dto/catalog.dto';

@Controller('catalog')
@UseGuards(TenantGuard)
export class CatalogController {
  constructor(private catalogService: CatalogService) {}

  @Post('upload')
  @UseInterceptors(FileInterceptor('file'))
  upload(@Req() req: any, @UploadedFile() file: Express.Multer.File) {
    return this.catalogService.uploadCatalog(req.tenant.id, file);
  }

  @Get('status/:jobId')
  getStatus(@Req() req: any, @Param('jobId') jobId: string) {
    return this.catalogService.getJobStatus(req.tenant.id, jobId);
  }

  @Get('products')
  listProducts(@Req() req: any, @Query() query: CatalogQueryDto) {
    return this.catalogService.listProducts(req.tenant.id, query.page, query.limit);
  }

  @Delete('products/:sku')
  deleteProduct(@Req() req: any, @Param('sku') sku: string) {
    return this.catalogService.deleteProduct(req.tenant.id, sku);
  }
}
