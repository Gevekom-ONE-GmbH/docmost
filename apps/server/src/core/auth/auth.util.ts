import { BadRequestException } from '@nestjs/common';
import { User, Workspace } from '@docmost/db/types/entity.types';
import { FastifyReply } from 'fastify';
import { UserRole } from '../../common/helpers/types/permission';
import { EnvironmentService } from '../../integrations/environment/environment.service';
import { createHmac } from 'node:crypto';

export function computeEmailSignature(
  email: string,
  workspaceId: string,
  appSecret: string,
): string {
  return createHmac('sha256', appSecret)
    .update(`${email.toLowerCase()}:${workspaceId}`)
    .digest('hex');
}

export function throwIfEmailNotVerified(opts: {
  isCloud: boolean;
  emailVerifiedAt: Date | null;
  email: string;
  workspaceId: string;
  appSecret: string;
}): void {
  if (!opts.isCloud || opts.emailVerifiedAt) return;

  const emailSignature = computeEmailSignature(
    opts.email,
    opts.workspaceId,
    opts.appSecret,
  );
  throw new BadRequestException({
    message:
      'Please verify your email address. Check your inbox for the verification link.',
    emailSignature,
  });
}

export const SSO_ENFORCED_MESSAGE = 'This workspace has enforced SSO login.';

export function validateSsoEnforcement(workspace: Workspace) {
  if (workspace.enforceSso) {
    throw new BadRequestException(SSO_ENFORCED_MESSAGE);
  }
}

/**
 * Gevekom B11: with enforced SSO only workspace owners may still use password
 * login and password reset. Everyone else (and unknown accounts) gets the
 * same generic error as before, so account existence is not revealed.
 */
export function validateSsoEnforcementForUser(
  workspace: Pick<Workspace, 'enforceSso'>,
  user: Pick<User, 'role'> | null | undefined,
) {
  if (workspace.enforceSso && user?.role !== UserRole.OWNER) {
    throw new BadRequestException(SSO_ENFORCED_MESSAGE);
  }
}

/**
 * Gevekom B11: an allowlist entry containing "@" is a full e-mail address
 * (case-insensitive exact match), any other entry is a domain.
 * An empty list allows every address.
 */
export function isEmailAllowed(
  userEmail: string,
  emailDomains: string[] | null | undefined,
): boolean {
  if (!emailDomains || emailDomains.length === 0) return true;

  const email = (userEmail ?? '').trim().toLowerCase();
  const at = email.lastIndexOf('@');
  if (at <= 0) return false;
  const domain = email.slice(at + 1);

  return emailDomains.some((entry) => {
    const value = (entry ?? '').trim().toLowerCase();
    if (!value) return false;
    if (value.startsWith('@')) return value.slice(1) === domain;
    if (value.includes('@')) return value === email;
    return value === domain;
  });
}

export function validateAllowedEmail(userEmail: string, workspace: Workspace) {
  if (!isEmailAllowed(userEmail, workspace.emailDomains)) {
    const emailDomain = (userEmail ?? '').split('@')[1]?.toLowerCase() ?? '';
    throw new BadRequestException(
      `The email domain "${emailDomain}" is not approved for this workspace.`,
    );
  }
}

/** Shared by AuthController and the SSO login (Gevekom B11). */
export function setAuthCookie(
  res: FastifyReply,
  token: string,
  environmentService: EnvironmentService,
) {
  res.setCookie('authToken', token, {
    httpOnly: true,
    sameSite: 'lax',
    path: '/',
    expires: environmentService.getCookieExpiresIn(),
    secure: environmentService.isHttps(),
  });
}
