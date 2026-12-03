import { IsEmail, IsOptional, IsString, Length, MaxLength } from 'class-validator';

export class TryCsvDto {
  @IsEmail()
  @MaxLength(160)
  email: string;

  /** The shop's name — becomes the trial tenant's name. Falls back to the email's domain. */
  @IsOptional()
  @IsString()
  @Length(1, 80)
  store?: string;

  /** Honeypot; see DemoRequestDto. */
  @IsOptional()
  @IsString()
  @MaxLength(200)
  website?: string;
}
