import { IsBoolean, IsInt, IsOptional, IsString, Length, Matches, Max, Min } from 'class-validator';

export class WidgetSearchDto {
  @IsString()
  @Length(2, 500)
  query: string;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(12)
  limit?: number;

  @IsOptional()
  @IsBoolean()
  ai?: boolean;
}

export class StorefrontSearchDto extends WidgetSearchDto {
  @IsString()
  @Matches(/^[a-z0-9][a-z0-9-]*\.myshopify\.com$/i)
  shop: string;
}

export class StorefrontActivationDto {
  @IsString()
  @Matches(/^[a-z0-9][a-z0-9-]*\.myshopify\.com$/i)
  shop: string;
}
