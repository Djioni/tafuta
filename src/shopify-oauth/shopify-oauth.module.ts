import { Module } from '@nestjs/common';
import { ShopifyOAuthController } from './shopify-oauth.controller';
import { AppEntryController } from './app-entry.controller';
import { ShopifyOAuthService } from './shopify-oauth.service';
import { WebhookRegistrar } from './webhook-registrar';
import { TokenService } from './token.service';

@Module({
  controllers: [ShopifyOAuthController, AppEntryController],
  providers: [ShopifyOAuthService, WebhookRegistrar, TokenService],
  exports: [ShopifyOAuthService, TokenService],
})
export class ShopifyOAuthModule {}
