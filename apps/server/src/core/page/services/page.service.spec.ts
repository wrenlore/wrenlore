jest.mock('@wrenlore/editor-ext', () => ({
  markdownToHtml: jest.fn(),
}));

jest.mock('@wrenlore/db/pagination/cursor-pagination', () => ({
  executeWithCursorPagination: jest.fn(),
}));

jest.mock('../../../common/helpers/prosemirror/utils', () => ({
  createYdocFromJson: jest.fn(),
  getAttachmentIds: jest.fn(() => []),
  getProsemirrorContent: jest.fn((content) => content),
  isAttachmentNode: jest.fn(() => false),
  removeMarkTypeFromDoc: jest.fn((doc) => doc),
}));

jest.mock(
  'src/collaboration/collaboration.util',
  () => ({
    htmlToJson: jest.fn(),
    jsonToNode: jest.fn(),
    jsonToText: jest.fn(() => ''),
  }),
  { virtual: true },
);

jest.mock('../../../collaboration/collaboration.gateway', () => ({
  CollaborationGateway: class CollaborationGateway {},
}));

import { PageService } from './page.service';
import { executeWithCursorPagination } from '@wrenlore/db/pagination/cursor-pagination';

describe('PageService page permissions', () => {
  const page = {
    id: 'page-id',
    workspaceId: 'workspace-id',
    spaceId: 'space-id',
  } as any;
  const authUser = { id: 'author-id' } as any;

  const createService = () => {
    const queryBuilder = {
      select: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
    };
    const trx = {
      deleteFrom: jest.fn().mockReturnValue({
        where: jest.fn().mockReturnThis(),
        execute: jest.fn().mockResolvedValue(undefined),
      }),
    };
    const db = {
      selectFrom: jest.fn().mockReturnValue(queryBuilder),
      transaction: jest.fn().mockReturnValue({
        execute: jest.fn((callback) => callback(trx)),
      }),
    };
    const pagePermissionRepo = {
      findPageAccessByPageId: jest.fn(),
      insertPageAccess: jest.fn().mockResolvedValue({ id: 'page-access-id' }),
      insertPagePermissions: jest.fn().mockResolvedValue(undefined),
      deletePageAccess: jest.fn().mockResolvedValue(undefined),
      getUserPageAccessLevel: jest.fn().mockResolvedValue({
        hasInheritedRestriction: false,
        canAccess: true,
        canEdit: true,
      }),
      getPagePermissionsPaginated: jest.fn().mockResolvedValue({
        items: [{ id: 'author-id', type: 'user', role: 'writer' }],
      }),
      hasRestrictedPagesInSpace: jest.fn().mockResolvedValue(false),
      filterAccessiblePageIdsWithPermissions: jest.fn().mockResolvedValue([]),
      getParentIdsWithAccessibleChildren: jest.fn().mockResolvedValue([]),
    };

    const service = new PageService(
      { withHasChildren: jest.fn().mockReturnValue('hasChildren') } as any,
      pagePermissionRepo as any,
      {} as any,
      db as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
    );

    return { service, pagePermissionRepo, trx, queryBuilder };
  };

  it('creates a restricted page access list and keeps the acting user as writer', async () => {
    const { service, pagePermissionRepo } = createService();
    pagePermissionRepo.findPageAccessByPageId.mockResolvedValue(undefined);

    await service.setPagePermissions(page, authUser, [
      { id: 'reader-id', type: 'user', role: 'reader' },
    ]);

    expect(pagePermissionRepo.insertPageAccess).toHaveBeenCalledWith(
      expect.objectContaining({
        pageId: page.id,
        workspaceId: page.workspaceId,
        spaceId: page.spaceId,
        accessLevel: 'restricted',
        creatorId: authUser.id,
      }),
      expect.anything(),
    );
    expect(pagePermissionRepo.insertPagePermissions).toHaveBeenCalledWith(
      expect.arrayContaining([
        expect.objectContaining({
          pageAccessId: 'page-access-id',
          userId: 'reader-id',
          role: 'reader',
        }),
        expect.objectContaining({
          pageAccessId: 'page-access-id',
          userId: authUser.id,
          role: 'writer',
        }),
      ]),
      expect.anything(),
    );
  });

  it('clears the direct page restriction', async () => {
    const { service, pagePermissionRepo } = createService();

    await service.clearPagePermissions(page, authUser.id);

    expect(pagePermissionRepo.deletePageAccess).toHaveBeenCalledWith(page.id);
  });

  it('shows explicit restricted-page readers and writers in the sidebar without leaking unrestricted pages when space read is missing', async () => {
    const { service, pagePermissionRepo } = createService();
    (executeWithCursorPagination as jest.Mock).mockResolvedValueOnce({
      items: [
        { id: 'reader-page-id', hasChildren: false },
        { id: 'writer-page-id', hasChildren: false },
        { id: 'unrestricted-page-id', hasChildren: false },
      ],
      meta: {},
    });
    pagePermissionRepo.hasRestrictedPagesInSpace.mockResolvedValue(true);
    pagePermissionRepo.filterAccessiblePageIdsWithPermissions.mockResolvedValue(
      [
        {
          id: 'reader-page-id',
          canEdit: false,
          hasAnyRestriction: true,
        },
        {
          id: 'writer-page-id',
          canEdit: true,
          hasAnyRestriction: true,
        },
        {
          id: 'unrestricted-page-id',
          canEdit: true,
          hasAnyRestriction: false,
        },
      ],
    );

    const result = await service.getSidebarPages(
      'space-id',
      { limit: 20 } as any,
      undefined,
      'user-id',
      false,
      false,
    );

    expect(result.items).toEqual([
      { id: 'reader-page-id', hasChildren: false, canEdit: false },
      { id: 'writer-page-id', hasChildren: false, canEdit: true },
    ]);
  });

  it('includes page kind in sidebar projections so Collection nodes retain their product actions', async () => {
    const { service, queryBuilder } = createService();
    (executeWithCursorPagination as jest.Mock).mockResolvedValueOnce({
      items: [],
      meta: {},
    });

    await service.getSidebarPages('space-id', { limit: 20 } as any);

    expect(queryBuilder.select).toHaveBeenCalledWith(
      expect.arrayContaining(['kind']),
    );
  });

  it('uses the same title revision and invalidation path for a record page header edit', async () => {
    const current = {
      ...page,
      kind: 'collection_record',
      parentPageId: 'collection-page-id',
      title: 'Before',
      icon: null,
      contributorIds: [],
    } as any;
    const updated = { ...current, title: 'After' } as any;
    const recordUpdate = {
      set: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      returning: jest.fn().mockReturnThis(),
      executeTakeFirst: jest.fn().mockResolvedValue({
        collectionId: 'collection-id',
        titleRevision: '4',
      }),
    };
    const eventInsert = {
      values: jest.fn().mockReturnThis(),
      execute: jest.fn().mockResolvedValue(undefined),
    };
    const recordSelect = {
      select: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      forUpdate: jest.fn().mockReturnThis(),
      executeTakeFirst: jest.fn().mockResolvedValue({
        collectionId: 'collection-id',
        titleRevision: '3',
      }),
    };
    const trx = {
      selectFrom: jest.fn().mockReturnValue(recordSelect),
      updateTable: jest.fn().mockReturnValue(recordUpdate),
      insertInto: jest.fn().mockReturnValue(eventInsert),
    };
    const db = {
      transaction: jest.fn().mockReturnValue({
        execute: jest.fn((callback) => callback(trx)),
      }),
    };
    const pageRepo = {
      findById: jest
        .fn()
        .mockResolvedValueOnce(current)
        .mockResolvedValueOnce(updated),
      updatePage: jest.fn().mockResolvedValue(undefined),
    };
    const pageHistory = {
      scheduleHistory: jest.fn().mockResolvedValue(undefined),
    };
    const queue = { add: jest.fn().mockResolvedValue(undefined) };
    const ws = { emitPageScopedEvent: jest.fn().mockResolvedValue(undefined) };
    const service = new PageService(
      pageRepo as any,
      {} as any,
      {} as any,
      db as any,
      {} as any,
      {} as any,
      {} as any,
      queue as any,
      {} as any,
      {} as any,
      {} as any,
      pageHistory as any,
      ws as any,
      { isCollectionsEnabled: jest.fn().mockResolvedValue(true) } as any,
    );

    const result = await service.update(
      current,
      {
        pageId: current.id,
        title: 'After',
        expectedTitleRevision: 3,
      },
      authUser,
    );

    expect(result).toEqual({ ...updated, titleRevision: 4 });
    expect(pageRepo.updatePage).toHaveBeenCalledWith(
      expect.objectContaining({ title: 'After', lastUpdatedById: authUser.id }),
      current.id,
      trx,
    );
    expect(trx.updateTable).toHaveBeenCalledWith('collectionRecords');
    expect(eventInsert.values).toHaveBeenCalledWith(
      expect.objectContaining({
        collectionId: 'collection-id',
        recordPageId: current.id,
        operation: 'title.updated',
        baseRevision: 3,
        committedRevision: '4',
      }),
    );
    expect(pageHistory.scheduleHistory).toHaveBeenCalledWith(
      current,
      [authUser.id],
      trx,
    );
    expect(ws.emitPageScopedEvent).toHaveBeenCalledWith(
      current.spaceId,
      current.parentPageId,
      expect.objectContaining({
        collectionId: 'collection-id',
        recordPageId: current.id,
        titleRevision: 4,
      }),
    );
  });

  it('rejects a stale generic record-title update before changing the page', async () => {
    const current = {
      ...page,
      kind: 'collection_record',
      parentPageId: 'collection-page-id',
      title: 'Current title',
      icon: null,
      contributorIds: [],
    } as any;
    const recordSelect = {
      select: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      forUpdate: jest.fn().mockReturnThis(),
      executeTakeFirst: jest.fn().mockResolvedValue({
        collectionId: 'collection-id',
        titleRevision: '5',
      }),
    };
    const trx = { selectFrom: jest.fn().mockReturnValue(recordSelect) };
    const db = {
      transaction: jest.fn().mockReturnValue({
        execute: jest.fn((callback) => callback(trx)),
      }),
    };
    const pageRepo = {
      findById: jest.fn().mockResolvedValue(current),
      updatePage: jest.fn(),
    };
    const queue = { add: jest.fn().mockResolvedValue(undefined) };
    const service = new PageService(
      pageRepo as any,
      {} as any,
      {} as any,
      db as any,
      {} as any,
      {} as any,
      {} as any,
      queue as any,
      queue as any,
      queue as any,
      {} as any,
      {} as any,
      {} as any,
      { isCollectionsEnabled: jest.fn().mockResolvedValue(true) } as any,
    );

    await expect(
      service.update(
        current,
        {
          pageId: current.id,
          title: 'Stale title',
          expectedTitleRevision: 4,
        },
        authUser,
      ),
    ).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'COLLECTION_TITLE_CONFLICT' }),
    });
    expect(pageRepo.updatePage).not.toHaveBeenCalled();
  });

  it('rejects generic edits to an archived Collection record', async () => {
    const current = {
      ...page,
      kind: 'collection_record',
      parentPageId: 'collection-page-id',
      title: 'Archived title',
      deletedAt: new Date('2026-12-01T10:00:00Z'),
      contributorIds: [],
    } as any;
    const recordSelect = {
      select: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      forUpdate: jest.fn().mockReturnThis(),
      executeTakeFirst: jest.fn().mockResolvedValue({
        collectionId: 'collection-id',
        titleRevision: '5',
      }),
    };
    const trx = { selectFrom: jest.fn().mockReturnValue(recordSelect) };
    const db = {
      transaction: jest.fn().mockReturnValue({
        execute: jest.fn((callback) => callback(trx)),
      }),
    };
    const pageRepo = {
      findById: jest.fn().mockResolvedValue(current),
      updatePage: jest.fn(),
    };
    const service = new PageService(
      pageRepo as any,
      {} as any,
      {} as any,
      db as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      { isCollectionsEnabled: jest.fn().mockResolvedValue(true) } as any,
    );

    await expect(
      service.update(
        current,
        {
          pageId: current.id,
          title: 'Archived records cannot change',
          expectedTitleRevision: 5,
        },
        authUser,
      ),
    ).rejects.toThrow('Collection record not found');
    expect(pageRepo.updatePage).not.toHaveBeenCalled();
  });

  it('rejects generic structured-page edits while Collections is disabled', async () => {
    const current = {
      ...page,
      kind: 'collection',
      title: 'Structured page',
      contributorIds: [],
    } as any;
    const db = {
      transaction: jest.fn().mockReturnValue({
        execute: jest.fn((callback) => callback({})),
      }),
    };
    const pageRepo = {
      findById: jest.fn().mockResolvedValue(current),
      updatePage: jest.fn(),
    };
    const settings = {
      isCollectionsEnabled: jest.fn().mockResolvedValue(false),
    };
    const service = new PageService(
      pageRepo as any,
      {} as any,
      {} as any,
      db as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      settings as any,
    );

    await expect(
      service.update(
        current,
        {
          pageId: current.id,
          title: 'Blocked title',
        },
        authUser,
      ),
    ).rejects.toThrow('Collections is not enabled in this workspace');
    expect(settings.isCollectionsEnabled).toHaveBeenCalledWith(
      current.workspaceId,
    );
    expect(pageRepo.updatePage).not.toHaveBeenCalled();
  });

  it.each([
    [
      'move',
      (service: PageService, root: any) =>
        service.movePageToSpace(root, 'target-space-id', authUser.id),
    ],
    [
      'duplicate',
      (service: PageService, root: any) =>
        service.duplicatePage(root, undefined, authUser),
    ],
  ])(
    'rejects %s for a document subtree containing a Collection',
    async (_operation, invoke) => {
      const root = {
        ...page,
        kind: 'document',
        position: 'a0',
      } as any;
      const pageRepo = {
        getPageAndDescendants: jest.fn().mockResolvedValue([
          root,
          {
            ...page,
            id: 'collection-page-id',
            parentPageId: root.id,
            kind: 'collection',
          },
        ]),
        updatePage: jest.fn(),
        updatePages: jest.fn(),
      };
      const service = new PageService(
        pageRepo as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
      );

      await expect(invoke(service, root)).rejects.toThrow(
        /Collection export\/import/,
      );
      expect(pageRepo.updatePage).not.toHaveBeenCalled();
      expect(pageRepo.updatePages).not.toHaveBeenCalled();
    },
  );

  it('restores a Collection page and its structured lifecycle atomically', async () => {
    const deletedAt = new Date('2026-12-01T10:00:00Z');
    const collectionPage = {
      ...page,
      kind: 'collection',
      deletedAt,
    } as any;
    const select = {
      select: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      forUpdate: jest.fn().mockReturnThis(),
      executeTakeFirst: jest.fn().mockResolvedValue({
        id: 'collection-id',
        schemaRevision: '7',
        archivedAt: deletedAt,
      }),
    };
    const collectionUpdate = {
      set: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      execute: jest.fn().mockResolvedValue(undefined),
    };
    const pagesUpdate = {
      set: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      returning: jest.fn().mockReturnThis(),
      execute: jest
        .fn()
        .mockResolvedValue([
          { id: collectionPage.id },
          { id: 'record-page-id' },
          { id: 'nested-record-page-id' },
        ]),
    };
    const eventInsert = {
      values: jest.fn().mockReturnThis(),
      execute: jest.fn().mockResolvedValue(undefined),
    };
    const trx = {
      selectFrom: jest.fn().mockReturnValue(select),
      withRecursive: jest.fn().mockReturnThis(),
      updateTable: jest.fn((table) =>
        table === 'pages' ? pagesUpdate : collectionUpdate,
      ),
      insertInto: jest.fn().mockReturnValue(eventInsert),
    };
    const db = {
      transaction: jest.fn().mockReturnValue({
        execute: jest.fn((callback) => callback(trx)),
      }),
    };
    const pageRepo = { restorePage: jest.fn() };
    const queue = { add: jest.fn().mockResolvedValue(undefined) };
    const eventEmitter = { emit: jest.fn() };
    const ws = { emitPageScopedEvent: jest.fn().mockResolvedValue(undefined) };
    const service = new PageService(
      pageRepo as any,
      {} as any,
      {} as any,
      db as any,
      {} as any,
      queue as any,
      queue as any,
      queue as any,
      eventEmitter as any,
      {} as any,
      {} as any,
      {} as any,
      ws as any,
    );

    await service.restorePage(collectionPage, authUser.id, page.workspaceId);

    expect(pageRepo.restorePage).not.toHaveBeenCalled();
    expect(trx.updateTable).toHaveBeenCalledWith('collections');
    expect(trx.withRecursive).toHaveBeenCalledWith(
      'descendants',
      expect.any(Function),
    );
    expect(trx.updateTable).toHaveBeenCalledWith('pages');
    expect(eventInsert.values).toHaveBeenCalledWith(
      expect.objectContaining({
        collectionId: 'collection-id',
        operation: 'collection.restored',
        beforeValue: { archivedAt: deletedAt.toISOString() },
        afterValue: { archivedAt: null },
      }),
    );
    expect(eventEmitter.emit).toHaveBeenCalledWith('page.restored', {
      pageIds: [collectionPage.id, 'record-page-id', 'nested-record-page-id'],
      workspaceId: page.workspaceId,
    });
    expect(ws.emitPageScopedEvent).toHaveBeenCalledWith(
      collectionPage.spaceId,
      collectionPage.id,
      expect.objectContaining({
        collectionId: 'collection-id',
        reason: 'collection.restored',
      }),
    );
  });
  it.each([
    [
      'soft delete',
      (service: PageService) =>
        service.removePage(page.id, authUser.id, page.workspaceId),
    ],
    [
      'permanent delete',
      (service: PageService) => service.forceDelete(page.id, page.workspaceId),
    ],
  ])(
    'rejects generic %s for a document subtree containing a Collection',
    async (_operation, invoke) => {
      const root = { ...page, kind: 'document' } as any;
      const subtreeQuery = {
        selectFrom: jest.fn().mockReturnThis(),
        selectAll: jest.fn().mockReturnThis(),
        execute: jest.fn().mockResolvedValue([
          { id: root.id, kind: 'document' },
          { id: 'collection-page-id', kind: 'collection' },
        ]),
      };
      const db = {
        withRecursive: jest.fn().mockReturnValue(subtreeQuery),
        deleteFrom: jest.fn(),
      };
      const pageRepo = {
        findById: jest.fn().mockResolvedValue(root),
        removePage: jest.fn(),
      };
      const queue = { add: jest.fn() };
      const service = new PageService(
        pageRepo as any,
        {} as any,
        {} as any,
        db as any,
        {} as any,
        queue as any,
        queue as any,
        queue as any,
        { emit: jest.fn() } as any,
        {} as any,
        {} as any,
        {} as any,
      );

      await expect(invoke(service)).rejects.toThrow(/Collection/);
      expect(pageRepo.removePage).not.toHaveBeenCalled();
      expect(queue.add).not.toHaveBeenCalled();
      expect(db.deleteFrom).not.toHaveBeenCalled();
    },
  );
});
