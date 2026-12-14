import {
  managedGroupExternalId,
  managedGroupName,
  MANAGED_GROUP_PREFIX,
  SsoGroupSync,
} from './sso-group-sync.service';
import { InMemoryGroupSyncRepo } from '../repos/sso-group-sync.fake.testspec';

const WS = 'ws-1';
const S1 = '0190a1b2-0000-7000-8000-000000000001';
const S2 = '0190a1b2-0000-7000-8000-000000000002';
const S3 = '0190a1b2-0000-7000-8000-000000000003';
const FOREIGN = '0190a1b2-0000-7000-8000-0000000000ff';
const DELETED = '0190a1b2-0000-7000-8000-0000000000dd';
const USER = { id: 'user-1', workspaceId: WS };
const ON = { id: 'prov-1', groupSync: true };

describe('SsoGroupSync', () => {
  let repo: InMemoryGroupSyncRepo;
  let groupUserService: any;
  let cache: any;
  let audit: any;
  let db: any;
  let sync: SsoGroupSync;
  const trx = { trx: true };

  beforeEach(() => {
    repo = new InMemoryGroupSyncRepo();
    repo.spaces = [
      { id: S1, name: 'Vertrieb', slug: 'vertrieb', workspaceId: WS },
      { id: S2, name: 'Technik', slug: 'technik', workspaceId: WS },
      { id: S3, name: null, slug: 'service', workspaceId: WS },
      { id: FOREIGN, name: 'Fremd', slug: 'fremd', workspaceId: 'ws-2' },
      {
        id: DELETED,
        name: 'Alt',
        slug: 'alt',
        workspaceId: WS,
        deletedAt: new Date(),
      },
    ];
    groupUserService = {
      getGroupAccess: jest.fn(async (groupIds: string[]) => ({
        spaceIds: repo.spaceMembers
          .filter((m) => m.groupId && groupIds.includes(m.groupId))
          .map((m) => m.spaceId),
        pageIds: [],
      })),
      removeWatchersAndFavoritesWithoutAccess: jest.fn(),
      revokeRealtimeAccess: jest.fn(),
    };
    cache = { del: jest.fn().mockResolvedValue(undefined) };
    audit = { log: jest.fn() };
    db = { transaction: jest.fn(() => ({ execute: (cb: any) => cb(trx) })) };
    sync = new SsoGroupSync(repo as any, groupUserService, cache, db, audit);
  });

  const managed = (spaceId: string) =>
    repo.groups.find(
      (g) => g.scimExternalId === managedGroupExternalId(spaceId),
    );
  const memberOf = (spaceId: string) =>
    repo.groupUsers.some(
      (gu) => gu.userId === USER.id && gu.groupId === managed(spaceId)?.id,
    );

  describe('readSpacesClaim', () => {
    it.each([
      [{}, null],
      [{ docmost_spaces: null }, null],
      [{ docmost_spaces: 'abc' }, null],
      [{ docmost_spaces: { 0: S1 } }, null],
      [{ docmost_spaces: [] }, []],
      [{ docmost_spaces: [S1, S1.toUpperCase(), ` ${S2} `] }, [S1, S2]],
      [{ docmost_spaces: [S1, 42, null, 'not-a-uuid', "1' OR 1=1"] }, [S1]],
    ])('%p -> %p', (claims, expected) => {
      expect(SsoGroupSync.readSpacesClaim(claims as any)).toEqual(expected);
    });

    it('caps very long lists', () => {
      const ids = Array.from(
        { length: 600 },
        (_, i) => `0190a1b2-0000-7000-8000-${String(i).padStart(12, '0')}`,
      );
      expect(
        SsoGroupSync.readSpacesClaim({ docmost_spaces: ids }),
      ).toHaveLength(500);
    });
  });

  it('names groups after the space (slug fallback, length cap)', () => {
    expect(managedGroupName({ name: 'Vertrieb', slug: 'v' })).toBe(
      'Vertrieb · Leser (Portal)',
    );
    expect(managedGroupName({ name: '  ', slug: 'service' })).toBe(
      'service · Leser (Portal)',
    );
    expect(managedGroupName({ name: 'x'.repeat(200), slug: 's' })).toHaveLength(
      100,
    );
  });

  it('does nothing when group sync is off', async () => {
    await sync.apply(
      USER,
      { docmost_spaces: [S1] },
      { id: 'p', groupSync: false },
    );
    expect(db.transaction).not.toHaveBeenCalled();
    expect(repo.groups).toHaveLength(0);
  });

  it('leaves memberships unchanged when the claim is missing', async () => {
    await sync.apply(USER, { docmost_spaces: [S1] }, ON);
    await sync.apply(USER, {}, ON);
    expect(memberOf(S1)).toBe(true);
    expect(db.transaction).toHaveBeenCalledTimes(1);
  });

  it('creates the managed group on demand, joins it to the space as reader and adds the user', async () => {
    await sync.apply(USER, { docmost_spaces: [S1] }, ON);

    expect(repo.groups).toEqual([
      expect.objectContaining({
        name: 'Vertrieb · Leser (Portal)',
        scimExternalId: `${MANAGED_GROUP_PREFIX}${S1}`,
        isExternal: true,
        workspaceId: WS,
        description: expect.stringContaining('Vom Portal verwaltet'),
      }),
    ]);
    expect(repo.spaceMembers).toEqual([
      { groupId: managed(S1).id, spaceId: S1, role: 'reader' },
    ]);
    expect(memberOf(S1)).toBe(true);
    expect(repo.roleOf(USER.id, S1)).toBe('reader');

    // single transaction, audit after commit, permission cache dropped
    expect(db.transaction).toHaveBeenCalledTimes(1);
    expect(audit.log.mock.calls.map(([p]) => p.event)).toEqual([
      'group.created',
      'space.member_added',
      'group.member_added',
    ]);
    expect(cache.del).toHaveBeenCalledWith(`perm:space-roles:user-1:${S1}`);
    expect(groupUserService.revokeRealtimeAccess).not.toHaveBeenCalled();
  });

  it('is idempotent on re-login', async () => {
    await sync.apply(USER, { docmost_spaces: [S1, S2] }, ON);
    audit.log.mockClear();
    repo.insertGroupIfAbsent.mockClear();

    await sync.apply(USER, { docmost_spaces: [S2, S1] }, ON);

    expect(repo.groups).toHaveLength(2);
    expect(repo.spaceMembers).toHaveLength(2);
    expect(repo.groupUsers).toHaveLength(2);
    expect(repo.insertGroupIfAbsent).not.toHaveBeenCalled();
    expect(audit.log).not.toHaveBeenCalled();
    expect(repo.removeUserFromGroup).not.toHaveBeenCalled();
  });

  it('removes the user from managed groups of spaces no longer claimed', async () => {
    await sync.apply(USER, { docmost_spaces: [S1, S2] }, ON);
    audit.log.mockClear();
    cache.del.mockClear();

    await sync.apply(USER, { docmost_spaces: [S1] }, ON);

    expect(memberOf(S1)).toBe(true);
    expect(memberOf(S2)).toBe(false);
    expect(repo.roleOf(USER.id, S2)).toBeUndefined();
    // group and its space membership stay for the other members
    expect(managed(S2)).toBeDefined();
    expect(repo.spaceMembers.some((m) => m.spaceId === S2)).toBe(true);
    expect(groupUserService.getGroupAccess).toHaveBeenCalledWith(
      [managed(S2).id],
      { trx },
    );
    expect(
      groupUserService.removeWatchersAndFavoritesWithoutAccess,
    ).toHaveBeenCalledWith([USER.id], [S2], trx);
    expect(groupUserService.revokeRealtimeAccess).toHaveBeenCalledWith(
      [USER.id],
      {
        spaceIds: [S2],
        pageIds: [],
      },
    );
    expect(audit.log).toHaveBeenCalledWith(
      expect.objectContaining({
        event: 'group.member_removed',
        resourceId: managed(S2).id,
      }),
    );
    expect(cache.del).toHaveBeenCalledWith(`perm:space-roles:user-1:${S2}`);
  });

  it('an empty claim removes all managed memberships but nothing else', async () => {
    repo.groups.push({
      id: 'manual',
      name: 'Redaktion',
      scimExternalId: null,
      isExternal: false,
      workspaceId: WS,
    });
    repo.groupUsers.push({ userId: USER.id, groupId: 'manual' });
    repo.spaceMembers.push({ userId: USER.id, spaceId: S3, role: 'writer' });
    await sync.apply(USER, { docmost_spaces: [S1, S2] }, ON);

    await sync.apply(USER, { docmost_spaces: [] }, ON);

    expect(repo.groupUsers).toEqual([{ userId: USER.id, groupId: 'manual' }]);
    expect(repo.roleOf(USER.id, S3)).toBe('writer');
    expect(repo.roleOf(USER.id, S1)).toBeUndefined();
  });

  it('keeps a higher direct role in a claimed space', async () => {
    repo.spaceMembers.push({ userId: USER.id, spaceId: S1, role: 'admin' });
    await sync.apply(USER, { docmost_spaces: [S1] }, ON);
    expect(repo.spaceMembers).toContainEqual({
      userId: USER.id,
      spaceId: S1,
      role: 'admin',
    });
    expect(repo.roleOf(USER.id, S1)).toBe('admin');

    await sync.apply(USER, { docmost_spaces: [] }, ON);
    expect(repo.roleOf(USER.id, S1)).toBe('admin');
  });

  it('leaves the role of a managed group that is already in the space as writer', async () => {
    repo.groups.push({
      id: 'g-existing',
      name: 'Vertrieb · Leser (Portal)',
      scimExternalId: managedGroupExternalId(S1),
      isExternal: true,
      workspaceId: WS,
    });
    repo.spaceMembers.push({
      groupId: 'g-existing',
      spaceId: S1,
      role: 'writer',
    });

    await sync.apply(USER, { docmost_spaces: [S1] }, ON);

    expect(repo.spaceMembers).toEqual([
      { groupId: 'g-existing', spaceId: S1, role: 'writer' },
    ]);
    expect(repo.roleOf(USER.id, S1)).toBe('writer');
    expect(audit.log.mock.calls.map(([p]) => p.event)).toEqual([
      'group.member_added',
    ]);
  });

  it('finds a renamed managed group by external id, not by name', async () => {
    repo.groups.push({
      id: 'g-renamed',
      name: 'Umbenannt von Admin',
      scimExternalId: managedGroupExternalId(S1),
      isExternal: true,
      workspaceId: WS,
    });
    await sync.apply(USER, { docmost_spaces: [S1] }, ON);
    expect(repo.groups).toHaveLength(1);
    expect(repo.groupUsers).toEqual([
      { userId: USER.id, groupId: 'g-renamed' },
    ]);
    // re-joins the space if an admin removed the group from it
    expect(repo.spaceMembers).toEqual([
      { groupId: 'g-renamed', spaceId: S1, role: 'reader' },
    ]);
  });

  it('skips unknown, deleted and foreign spaces', async () => {
    const unknown = '0190a1b2-0000-7000-8000-00000000abcd';
    await sync.apply(
      USER,
      { docmost_spaces: [unknown, DELETED, FOREIGN, S1] },
      ON,
    );
    expect(repo.groups.map((g) => g.scimExternalId)).toEqual([
      managedGroupExternalId(S1),
    ]);
    expect(repo.findSpaces).toHaveBeenCalledWith(
      [unknown, DELETED, FOREIGN, S1],
      WS,
      trx,
    );
  });

  it('uses a suffixed name when an unrelated group has the name', async () => {
    repo.groups.push({
      id: 'other',
      name: 'vertrieb · leser (portal)',
      scimExternalId: null,
      isExternal: false,
      workspaceId: WS,
    });
    await sync.apply(USER, { docmost_spaces: [S1] }, ON);
    expect(managed(S1).name).toBe(
      `Vertrieb · Leser (Portal) ${S1.slice(0, 8)}`,
    );
    expect(repo.groupUsers).toEqual([
      { userId: USER.id, groupId: managed(S1).id },
    ]);
  });

  it('uses a group created concurrently by another login', async () => {
    repo.raceOnNextInsert = {
      id: 'g-race',
      name: 'Vertrieb · Leser (Portal)',
      scimExternalId: managedGroupExternalId(S1),
      isExternal: true,
      workspaceId: WS,
    };
    await sync.apply(USER, { docmost_spaces: [S1] }, ON);
    expect(repo.groups).toHaveLength(1);
    expect(repo.groupUsers).toEqual([{ userId: USER.id, groupId: 'g-race' }]);
    expect(audit.log.mock.calls.map(([p]) => p.event)).not.toContain(
      'group.created',
    );
  });

  it('skips a space whose group cannot be created at all', async () => {
    const base = 'Vertrieb · Leser (Portal)';
    for (const [id, name] of [
      ['a', base],
      ['b', `${base} ${S1.slice(0, 8)}`],
    ]) {
      repo.groups.push({
        id,
        name,
        scimExternalId: null,
        isExternal: false,
        workspaceId: WS,
      });
    }
    await sync.apply(USER, { docmost_spaces: [S1, S2] }, ON);
    expect(managed(S1)).toBeUndefined();
    expect(memberOf(S2)).toBe(true);
  });

  it('never touches managed groups of another workspace', async () => {
    repo.groups.push({
      id: 'g-other-ws',
      name: 'x',
      scimExternalId: managedGroupExternalId(FOREIGN),
      isExternal: true,
      workspaceId: 'ws-2',
    });
    repo.groupUsers.push({ userId: USER.id, groupId: 'g-other-ws' });
    await sync.apply(USER, { docmost_spaces: [] }, ON);
    expect(repo.groupUsers).toEqual([
      { userId: USER.id, groupId: 'g-other-ws' },
    ]);
  });

  it('syncInTransaction defers side effects to afterCommit', async () => {
    const result = await sync.syncInTransaction(USER, [S1], trx as any);
    expect(audit.log).not.toHaveBeenCalled();
    expect(cache.del).not.toHaveBeenCalled();
    expect(result.affectedSpaceIds).toEqual([S1]);
    expect(result.revoked).toBeNull();
    await sync.afterCommit(USER, result);
    expect(audit.log).toHaveBeenCalledTimes(3);
    expect(cache.del).toHaveBeenCalledTimes(1);
  });

  it('afterCommit never throws', async () => {
    cache.del.mockRejectedValue(new Error('redis down'));
    groupUserService.revokeRealtimeAccess.mockRejectedValue(
      new Error('ws down'),
    );
    await expect(
      sync.afterCommit(USER, {
        affectedSpaceIds: [S1],
        revoked: { spaceIds: [S1], pageIds: [] },
        audit: [],
      }),
    ).resolves.toBeUndefined();
  });

  it('hasAccessibleSpace only counts existing spaces of the workspace', async () => {
    await expect(sync.hasAccessibleSpace([S1], WS)).resolves.toBe(true);
    await expect(sync.hasAccessibleSpace([FOREIGN, DELETED], WS)).resolves.toBe(
      false,
    );
    await expect(sync.hasAccessibleSpace([], WS)).resolves.toBe(false);
  });
});
