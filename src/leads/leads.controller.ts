import {
  BadRequestException, Body, Controller, Get, HttpCode, Param, Post, Req, Res,
  UploadedFile, UseGuards, UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { Request, Response } from 'express';
import { DemoAccessService } from './demo-access.service';
import { DemoRequestDto } from './demo-request.dto';
import { TrialCatalogService } from './trial-catalog.service';
import { TryCsvDto } from './try-csv.dto';
import { TenantGuard } from '../tenant/tenant.guard';
import { AllowApiKey } from '../tenant/allow-api-key.decorator';

const MAX_CSV_BYTES = 2 * 1024 * 1024;

@Controller('leads')
export class LeadsController {
  constructor(
    private readonly demoAccess: DemoAccessService,
    private readonly trialCatalog: TrialCatalogService,
  ) {}

  /** The landing page's "Request a demo" form. Public, rate-limited per connection. */
  @Post('demo-request')
  @HttpCode(200)
  async demoRequest(
    @Body() body: DemoRequestDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    res.setHeader('Cache-Control', 'no-store');
    return this.demoAccess.request(body, clientAddress(req));
  }

  /**
   * "Try it with your own catalogue": multipart with an email and a CSV.
   * Creates a trial tenant and starts indexing; the response carries the
   * publishable key the sandbox widget searches with.
   */
  @Post('try-csv')
  @HttpCode(200)
  @UseInterceptors(FileInterceptor('file', {
    limits: { fileSize: MAX_CSV_BYTES, files: 1 },
    fileFilter: (_req, file, cb) => {
      const ok = /\.csv$/i.test(file.originalname) || /csv|text\/plain/i.test(file.mimetype);
      cb(ok ? null : new BadRequestException('Attach a .csv file.'), ok);
    },
  }))
  async tryCsv(
    @Body() body: TryCsvDto,
    @UploadedFile() file: Express.Multer.File | undefined,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    res.setHeader('Cache-Control', 'no-store');
    return this.trialCatalog.create(body, file, clientAddress(req));
  }

  /** Indexing progress, readable with the trial's own publishable key. */
  @Get('try-csv/status/:jobId')
  @UseGuards(TenantGuard)
  @AllowApiKey()
  tryCsvStatus(@Req() req: Request & { tenant: { id: string } }, @Param('jobId') jobId: string) {
    return this.trialCatalog.status(req.tenant.id, jobId);
  }
}

/** Behind Container Apps' ingress the caller is in x-forwarded-for; `req.ip` is the proxy. */
function clientAddress(req: Request): string {
  const forwarded = req.headers['x-forwarded-for'];
  const first = (Array.isArray(forwarded) ? forwarded[0] : forwarded)?.split(',')[0]?.trim();
  return first || req.ip || req.socket?.remoteAddress || '';
}
