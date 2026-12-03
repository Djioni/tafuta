import { IsNotEmpty, IsString } from 'class-validator';

export class ShopifySyncDto {
  /** "acme", "acme.myshopify.com" or the full admin URL. */
  @IsString()
  @IsNotEmpty()
  shop: string;

  /** Admin API access token for the shop (shpat_...). */
  @IsString()
  @IsNotEmpty()
  accessToken: string;
}
