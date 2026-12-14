/**
 * Test helper (not a test suite; the "testspec.ts" suffix keeps it out of the
 * production build and out of Jest's *.spec.ts pattern).
 *
 * In-memory stand-in for SsoGroupSyncRepo with the same idempotency
 * semantics as the SQL (ON CONFLICT DO NOTHING, unique group names).
 */
import { ManagedGroup, SyncSpace } from './sso-group-sync.repo';

export type FakeSpace = SyncSpace & { workspaceId: string; deletedAt?: Date };
export type FakeGroup = ManagedGroup & {
  workspaceId: string;
  description?: string;
  isExternal: boolean;
  scimExternalId: string | null;
};
export type FakeSpaceMember = {
  spaceId: string;
  groupId?: string;
  userId?: string;
  role: string;
};

export class InMemoryGroupSyncRepo {
  spaces: FakeSpace[] = [];
  groups: FakeGroup[] = [];
  spaceMembers: FakeSpaceMember[] = [];
  groupUsers: { userId: string; groupId: string }[] = [];
  private seq = 0;
  /** Simulates a concurrent login creating the group right before our insert. */
  raceOnNextInsert: FakeGroup | null = null;

  findSpaces = jest.fn(async (ids: string[], workspaceId: string) =>
    this.spaces
      .filter(
        (s) =>
          ids.includes(s.id) && s.workspaceId === workspaceId && !s.deletedAt,
      )
      .map(({ id, name, slug }) => ({ id, name, slug })),
  );

  findGroupByExternalId = jest.fn(
    async (externalId: string, workspaceId: string) => {
      const g = this.groups.find(
        (x) => x.scimExternalId === externalId && x.workspaceId === workspaceId,
      );
      return g
        ? { id: g.id, name: g.name, scimExternalId: g.scimExternalId }
        : undefined;
    },
  );

  insertGroupIfAbsent = jest.fn(
    async (values: {
      name: string;
      description: string;
      scimExternalId: string;
      workspaceId: string;
    }) => {
      if (this.raceOnNextInsert) {
        this.groups.push(this.raceOnNextInsert);
        this.raceOnNextInsert = null;
      }
      const conflict = this.groups.some(
        (g) =>
          g.workspaceId === values.workspaceId &&
          (g.name.toLowerCase() === values.name.toLowerCase() ||
            g.scimExternalId === values.scimExternalId),
      );
      if (conflict) return undefined;
      const group: FakeGroup = {
        id: `group-${++this.seq}`,
        isExternal: true,
        ...values,
      };
      this.groups.push(group);
      return {
        id: group.id,
        name: group.name,
        scimExternalId: group.scimExternalId,
      };
    },
  );

  addGroupToSpaceIfAbsent = jest.fn(
    async (groupId: string, spaceId: string, role: string) => {
      if (
        this.spaceMembers.some(
          (m) => m.groupId === groupId && m.spaceId === spaceId,
        )
      ) {
        return false;
      }
      this.spaceMembers.push({ groupId, spaceId, role });
      return true;
    },
  );

  findManagedMemberships = jest.fn(
    async (userId: string, workspaceId: string, prefix: string) =>
      this.groupUsers
        .filter((gu) => gu.userId === userId)
        .map((gu) => this.groups.find((g) => g.id === gu.groupId))
        .filter(
          (g) =>
            g &&
            g.workspaceId === workspaceId &&
            g.scimExternalId?.startsWith(prefix),
        )
        .map((g) => ({
          id: g.id,
          name: g.name,
          scimExternalId: g.scimExternalId,
        })),
  );

  addUserToGroupIfAbsent = jest.fn(async (userId: string, groupId: string) => {
    if (
      this.groupUsers.some((x) => x.userId === userId && x.groupId === groupId)
    ) {
      return false;
    }
    this.groupUsers.push({ userId, groupId });
    return true;
  });

  removeUserFromGroup = jest.fn(async (userId: string, groupId: string) => {
    this.groupUsers = this.groupUsers.filter(
      (x) => !(x.userId === userId && x.groupId === groupId),
    );
  });

  /** Highest role of the user in a space (direct or via groups), like core. */
  roleOf(userId: string, spaceId: string): string | undefined {
    const order = ['reader', 'writer', 'admin'];
    const groupIds = this.groupUsers
      .filter((gu) => gu.userId === userId)
      .map((gu) => gu.groupId);
    const roles = this.spaceMembers
      .filter(
        (m) =>
          m.spaceId === spaceId &&
          (m.userId === userId || (m.groupId && groupIds.includes(m.groupId))),
      )
      .map((m) => m.role);
    return roles.sort((a, b) => order.indexOf(b) - order.indexOf(a))[0];
  }
}
