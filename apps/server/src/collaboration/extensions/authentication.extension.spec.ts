import { AuthenticationExtension } from './authentication.extension';

describe('AuthenticationExtension Collections gate', () => {
  const createExtension = ({
    kind = 'collection_record',
    enabled = false,
  }: {
    kind?: 'document' | 'collection' | 'collection_record';
    enabled?: boolean;
  } = {}) => {
    const tokenService = {
      verifyJwt: jest.fn().mockResolvedValue({
        sub: 'user-id',
        workspaceId: 'workspace-id',
      }),
    };
    const userRepo = {
      findById: jest.fn().mockResolvedValue({
        id: 'user-id',
        disabledAt: null,
      }),
    };
    const pageRepo = {
      findById: jest.fn().mockResolvedValue({
        id: 'page-id',
        spaceId: 'space-id',
        workspaceId: 'workspace-id',
        kind,
        deletedAt: null,
      }),
    };
    const spaceMemberRepo = {
      getUserSpaceRoles: jest
        .fn()
        .mockResolvedValue([{ userId: 'user-id', role: 'writer' }]),
    };
    const pagePermissionRepo = {
      canUserEditPage: jest.fn().mockResolvedValue({
        hasAnyRestriction: false,
        canAccess: true,
        canEdit: true,
      }),
    };
    const instanceSettingRepo = {
      isCollectionsEnabled: jest.fn().mockResolvedValue(enabled),
    };

    return {
      extension: new AuthenticationExtension(
        tokenService as any,
        userRepo as any,
        pageRepo as any,
        spaceMemberRepo as any,
        pagePermissionRepo as any,
        instanceSettingRepo as any,
      ),
      instanceSettingRepo,
    };
  };

  it('forces Collection collaboration connections read-only while Collections is disabled', async () => {
    const { extension, instanceSettingRepo } = createExtension();
    const data = {
      documentName: 'page.page-id',
      token: 'collab-token',
      connectionConfig: { readOnly: false },
    } as any;

    await extension.onAuthenticate(data);

    expect(instanceSettingRepo.isCollectionsEnabled).toHaveBeenCalledWith(
      'workspace-id',
    );
    expect(data.connectionConfig.readOnly).toBe(true);
  });

  it('keeps an enabled Collection collaboration connection writable', async () => {
    const { extension } = createExtension({ enabled: true });
    const data = {
      documentName: 'page.page-id',
      token: 'collab-token',
      connectionConfig: { readOnly: false },
    } as any;

    await extension.onAuthenticate(data);

    expect(data.connectionConfig.readOnly).toBe(false);
  });

  it('does not apply the Collections setting to ordinary documents', async () => {
    const { extension, instanceSettingRepo } = createExtension({
      kind: 'document',
    });
    const data = {
      documentName: 'page.page-id',
      token: 'collab-token',
      connectionConfig: { readOnly: false },
    } as any;

    await extension.onAuthenticate(data);

    expect(instanceSettingRepo.isCollectionsEnabled).not.toHaveBeenCalled();
    expect(data.connectionConfig.readOnly).toBe(false);
  });
});
