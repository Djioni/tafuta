import { IsEmail, IsOptional, IsString, Length, Matches, MaxLength } from 'class-validator';

export class DemoRequestDto {
  @IsEmail()
  @MaxLength(160)
  email: string;

  @IsOptional()
  @IsString()
  @Length(1, 80)
  name?: string;

  @IsOptional()
  @IsString()
  @Matches(/^[a-z0-9][a-z0-9-]*\.myshopify\.com$/i)
  shop?: string;

  /**
   * Honeypot. The form hides this field; a human never fills it, a form
   * bot fills everything. Declared here only because the validation pipe
   * rejects unknown properties, which would tell the bot which field to drop.
   */
  @IsOptional()
  @IsString()
  @MaxLength(200)
  website?: string;
}
