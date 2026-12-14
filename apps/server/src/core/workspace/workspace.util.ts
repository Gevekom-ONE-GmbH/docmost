import { ForbiddenException } from '@nestjs/common';
import { UserRole } from '../../common/helpers/types/permission';
import {
  SUPPORTED_LOCALES,
  WorkspaceUserListStatus,
} from './workspace.constants';
import { collapseBlankLines, stripLinks } from '../../common/helpers';

export function isAdminActingOnOwner(
  authUserRole: string,
  targetRole: string,
): boolean {
  return authUserRole === UserRole.ADMIN && targetRole === UserRole.OWNER;
}

// without manage rights only active users are listed
export function resolveWorkspaceUserListStatus(
  status: WorkspaceUserListStatus | undefined,
  canManageMembers: boolean,
): WorkspaceUserListStatus {
  if (canManageMembers) {
    return status ?? 'active';
  }
  if (status === 'deactivated' || status === 'deleted') {
    throw new ForbiddenException();
  }
  return 'active';
}

export type PageEditMode = 'read' | 'edit';

export function getWorkspaceDefaultPageEditMode(
  workspace: { settings?: unknown } | null | undefined,
): PageEditMode | undefined {
  const settings = (workspace?.settings ?? {}) as {
    defaultPageEditMode?: unknown;
  };
  const mode = settings.defaultPageEditMode;
  if (mode === 'read' || mode === 'edit') {
    return mode;
  }
  return undefined;
}

export function getWorkspaceDefaultLocale(
  workspace: { settings?: unknown } | null | undefined,
): string | undefined {
  const settings = (workspace?.settings ?? {}) as {
    defaultLocale?: unknown;
  };
  const locale = settings.defaultLocale;
  if (typeof locale === 'string' && SUPPORTED_LOCALES.includes(locale)) {
    return locale;
  }
  return undefined;
}

export function normalizeInvitationMessage(
  message?: string | null,
): string | null {
  if (!message) return null;
  const normalized = collapseBlankLines(
    stripLinks(message.replace(/\r\n?/g, '\n'))
      .replace(/[ \t]+/g, ' ')
      .replace(/ ?\n ?/g, '\n'),
  ).trim();
  return normalized || null;
}

export function seatLimitReachedMessage(limit: number, used: number): string {
  const verb = used === 1 ? 'is' : 'are';
  return `Your Starter license has ${limit} seats and ${used} ${verb} in use. Deactivate a member to free a seat.`;
}

// Gevekom B11: workspace e-mail allowlist entries (domains or full addresses)
const EMAIL_DOMAIN_REGEX =
  /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9][a-z0-9-]{0,61}[a-z0-9]$/;
const EMAIL_LOCAL_PART_REGEX = /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]{1,64}$/;

/** Lower-case and trim; a leading "@" marks a domain and is dropped. */
export function normalizeEmailDomainEntry(entry: string): string {
  return (entry ?? '').trim().toLowerCase().replace(/^@/, '');
}

/** A normalized entry is either a domain or a full e-mail address. */
export function isValidEmailDomainEntry(entry: string): boolean {
  if (!entry || entry.length > 254) return false;
  const at = entry.indexOf('@');
  if (at === -1) return EMAIL_DOMAIN_REGEX.test(entry);
  if (at !== entry.lastIndexOf('@')) return false;
  const local = entry.slice(0, at);
  const domain = entry.slice(at + 1);
  return (
    EMAIL_LOCAL_PART_REGEX.test(local) &&
    !local.startsWith('.') &&
    !local.endsWith('.') &&
    !local.includes('..') &&
    EMAIL_DOMAIN_REGEX.test(domain)
  );
}
