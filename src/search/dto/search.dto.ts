import { IsString, IsOptional, IsObject, IsNumber, Min, Max } from 'class-validator';

export class SearchDto {
  @IsString() query: string;
  @IsOptional() @IsObject() filters?: Record<string, unknown>;
  @IsOptional() @IsNumber() @Min(1) @Max(50) limit?: number = 10;
}

export class SuggestDto {
  @IsString() q: string;
}
