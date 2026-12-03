import { Controller, Get, Logger, Query, Req, Res } from '@nestjs/common';
import { Request, Response } from 'express';
import { ShopifyOAuthService } from './shopify-oauth.service';
import { setSessionCookie } from './session-cookie';

/**
 * Unauthenticated by design: these are the endpoints Shopify itself drives
 * during an install. Their protection is the HMAC signature and the signed
 * state nonce, not a credential the merchant's browser could not supply.
 */
@Controller('shopify/oauth')
export class ShopifyOAuthController {
  private readonly logger = new Logger(ShopifyOAuthController.name);

  constructor(private oauth: ShopifyOAuthService) {}

  /** Entry point: /shopify/oauth/install?shop=acme.myshopify.com */
  @Get('install')
  install(@Query('shop') shop: string, @Res() res: Response) {
    res.redirect(this.oauth.buildInstallUrl(shop));
  }

  @Get('callback')
  async callback(@Req() req: Request, @Res() res: Response) {
    const tenant = await this.oauth.handleCallback(
      req.query as Record<string, string | string[] | undefined>,
    );

    // To the app's own homepage, which is where review expects an install to
    // end. That page then offers the theme editor deep link — going straight
    // there instead is reported as "did not redirect to the app", and the
    // admin apps list, the destination before it, left the merchant with
    // nothing to act on at all.
    //
    // shopDomain is nullable on the model because non-Shopify tenants exist;
    // an install always sets it, so a missing one means something is wrong and
    // the apps list is the only safe place left to send the merchant.
    const shop = tenant.shopDomain;
    if (!shop) {
      this.logger.error(`Install for tenant ${tenant.id} finished with no shop domain`);
      return res.redirect('https://admin.shopify.com/');
    }
    // The session rides the redirect as an HttpOnly cookie, not in the URL:
    // a credential in a query string is copied into browser history and
    // into anything that logs a request line.
    setSessionCookie(res, this.oauth.issueSessionFor(shop));
    res.redirect(this.oauth.buildHomeUrl(shop));
  }
}
