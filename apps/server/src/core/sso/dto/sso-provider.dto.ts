import { Transform } from 'class-transformer';
import {
  IsBoolean,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
} from 'class-validator';

const trim = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;

export class CreateSsoProviderDto {
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  name: string;

  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(500)
  oidcIssuer: string;

  /** May be empty while the app is not yet registered at the IdP. */
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(255)
  oidcClientId?: string;

  /** Write-only; omitted or empty = no secret (create) / unchanged (update). */
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  oidcClientSecret?: string;

  @IsOptional()
  @IsBoolean()
  isEnabled?: boolean;

  @IsOptional()
  @IsBoolean()
  allowSignup?: boolean;

  /** Teil C3: sync the docmost_spaces claim into managed reader groups. */
  @IsOptional()
  @IsBoolean()
  groupSync?: boolean;

  /**
   * B12: on computers with the gevekom local daemon the login page starts this
   * provider right away and shows no password form.
   */
  @IsOptional()
  @IsBoolean()
  daemonAutoLogin?: boolean;
}

export class SsoProviderIdDto {
  @IsUUID()
  providerId: string;
}

export class UpdateSsoProviderDto extends SsoProviderIdDto {
  @IsOptional()
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  name?: string;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(500)
  oidcIssuer?: string;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(255)
  oidcClientId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  oidcClientSecret?: string;

  @IsOptional()
  @IsBoolean()
  isEnabled?: boolean;

  @IsOptional()
  @IsBoolean()
  allowSignup?: boolean;

  /** Teil C3: sync the docmost_spaces claim into managed reader groups. */
  @IsOptional()
  @IsBoolean()
  groupSync?: boolean;

  /**
   * B12: on computers with the gevekom local daemon the login page starts this
   * provider right away and shows no password form.
   */
  @IsOptional()
  @IsBoolean()
  daemonAutoLogin?: boolean;
}

/** Shape returned to clients. The client secret is never returned. */
export type SsoProviderResponse = {
  id: string;
  name: string;
  type: 'oidc';
  oidcIssuer: string;
  oidcClientId: string;
  hasSecret: boolean;
  isEnabled: boolean;
  allowSignup: boolean;
  groupSync: boolean;
  daemonAutoLogin: boolean;
  callbackUrl: string;
  createdAt: Date;
  updatedAt: Date;
};
