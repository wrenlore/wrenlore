/**
 * Opt-in integration coverage against a migrated PostgreSQL database.
 *
 * COLLECTION_INTEGRATION_DB=postgresql://... \
 *   pnpm --filter ./apps/server test --runInBand collection.integration
 */
import { CamelCasePlugin, Kysely, sql } from 'kysely';
import { PostgresJSDialect } from 'kysely-postgres-js';
import { CollectionRepo } from '@wrenlore/db/repos/collection/collection.repo';
import { CollectionService } from './collection.service';

jest.mock('../page/services/page.service', () => ({
  PageService: class PageService {},
}));
jest.setTimeout(30_000);

// eslint-disable-next-line @typescript-eslint/no-var-requires
const postgresModule = require('postgres');
const postgres = postgresModule.default ?? postgresModule;

const describeIf = process.env.COLLECTION_INTEGRATION_DB
  ? describe
  : describe.skip;

describeIf('Collections server vertical with real PostgreSQL', () => {
  let db: Kysely<any>;
  let service: CollectionService;
  let workspace: any;
  let space: any;
  let owner: any;
  let deniedUser: any;
  let slugCounter = 0;
  let ws: { emitPageScopedEvent: jest.Mock };

  beforeAll(async () => {
    db = new Kysely<any>({
      dialect: new PostgresJSDialect({
        postgres: postgres(process.env.COLLECTION_INTEGRATION_DB!),
      }),
      plugins: [new CamelCasePlugin()],
    });

    await db
      .deleteFrom('workspaces')
      .where('hostname', '=', 'collections-integration')
      .execute();
    workspace = await db
      .insertInto('workspaces')
      .values({
        name: 'Collections integration',
        hostname: 'collections-integration',
      })
      .returningAll()
      .executeTakeFirstOrThrow();
    owner = await db
      .insertInto('users')
      .values({
        email: 'collections-owner@example.test',
        name: 'Collections Owner',
        role: 'owner',
        workspaceId: workspace.id,
      })
      .returningAll()
      .executeTakeFirstOrThrow();
    deniedUser = await db
      .insertInto('users')
      .values({
        email: 'collections-denied@example.test',
        name: 'Denied Reader',
        role: 'member',
        workspaceId: workspace.id,
      })
      .returningAll()
      .executeTakeFirstOrThrow();
    space = await db
      .insertInto('spaces')
      .values({
        name: 'Collections',
        slug: 'collections-integration',
        creatorId: owner.id,
        workspaceId: workspace.id,
      })
      .returningAll()
      .executeTakeFirstOrThrow();

    const pageRepo = {
      findById: async (pageId: string, opts?: { trx?: Kysely<any> }) => {
        const database = opts?.trx ?? db;
        return database
          .selectFrom('pages')
          .selectAll()
          .where('id', '=', pageId)
          .executeTakeFirst();
      },
      updatePage: async (data: any, pageId: string, trx?: Kysely<any>) =>
        (trx ?? db)
          .updateTable('pages')
          .set({ ...data, updatedAt: new Date() })
          .where('id', '=', pageId)
          .execute(),
    };
    const pageService = {
      create: async (
        userId: string,
        workspaceId: string,
        dto: any,
        trx: Kysely<any>,
        kind: string,
      ) => {
        slugCounter += 1;
        return trx
          .insertInto('pages')
          .values({
            slugId: `collection-test-${slugCounter}`,
            title: dto.title ?? '',
            position: `a${slugCounter}`,
            parentPageId: dto.parentPageId ?? null,
            spaceId: dto.spaceId,
            creatorId: userId,
            workspaceId,
            lastUpdatedById: userId,
            kind,
          })
          .returningAll()
          .executeTakeFirstOrThrow();
      },
      notifyCreated: jest.fn(),
    };
    const pageAccess = {
      validateCanEdit: jest.fn().mockResolvedValue({ hasRestriction: false }),
      validateCanViewWithPermissions: jest
        .fn()
        .mockResolvedValue({ canEdit: true, hasRestriction: false }),
    };
    const pagePermissions = {
      filterAccessiblePageIdsWithPermissions: jest.fn(async (ids: string[]) =>
        ids.map((id) => ({
          id,
          canEdit: true,
          hasAnyRestriction: false,
        })),
      ),
    };
    const ability = {
      createForUser: jest.fn().mockResolvedValue({
        can: () => true,
        cannot: () => false,
      }),
    };
    const audit = { log: jest.fn(), logWithContext: jest.fn() };
    ws = { emitPageScopedEvent: jest.fn() };
    const environment = { getAppSecret: () => 'collections-test-secret' };

    service = new CollectionService(
      db as any,
      new CollectionRepo(db as any),
      pageRepo as any,
      { scheduleHistory: jest.fn() } as any,
      pagePermissions as any,
      pageService as any,
      pageAccess as any,
      ability as any,
      ws as any,
      environment as any,
      audit as any,
    );
  });

  afterAll(async () => {
    await db.deleteFrom('workspaces').where('id', '=', workspace.id).execute();
    await db.destroy();
  });

  it('creates, writes, conflicts, authorizes and paginates page-backed records', async () => {
    const collection = await service.createCollection(
      { title: 'Delivery register', spaceId: space.id },
      owner,
      workspace,
    );
    expect(collection.page.kind).toBe('collection');
    expect(collection.schemaRevision).toBe(1);
    expect(collection.views[0].definition.visibleColumns).toEqual([
      { kind: 'title' },
    ]);
    const collectionByPage = await service.getCollectionByPage(
      collection.page.id,
      owner,
    );
    expect(collectionByPage.id).toBe(collection.id);
    expect(collectionByPage.people).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: owner.id, name: owner.name }),
        expect.objectContaining({ id: deniedUser.id, name: deniedUser.name }),
      ]),
    );

    const emptySchemaRecord = await service.createRecord(
      {
        collectionId: collection.id,
        title: 'No properties yet',
        initialValues: {},
      },
      owner,
    );
    const emptySchemaQuery = await service.query(
      { collectionId: collection.id, limit: 50 },
      owner,
    );
    expect(emptySchemaQuery.rows).toHaveLength(1);
    expect(emptySchemaQuery.rows[0].pageId).toBe(emptySchemaRecord.page.id);
    const emptyArchive = await service.exportCanonicalArchive(
      collection.id,
      owner,
    );
    expect(emptyArchive.collection.properties).toEqual([]);
    expect(emptyArchive.collection.records).toHaveLength(1);
    expect(emptyArchive.collection.records[0].values).toEqual([]);
    await service.archiveRecord(
      {
        collectionId: collection.id,
        recordPageId: emptySchemaRecord.page.id,
      },
      owner,
    );

    const estimate = await service.createProperty(
      {
        collectionId: collection.id,
        expectedSchemaRevision: 1,
        name: 'Estimate',
        type: 'number',
        config: { format: 'plain', scale: 2 },
        viewId: collection.views[0].id,
        expectedViewRevision: collection.views[0].revision,
      },
      owner,
    );
    const collectionWithEstimate = await service.getCollection(
      collection.id,
      owner,
    );
    expect(collectionWithEstimate.views[0]).toMatchObject({
      revision: 2,
      definition: {
        visibleColumns: [
          { kind: 'title' },
          { kind: 'property', propertyId: estimate.id },
        ],
        columnConfig: {
          [`property:${estimate.id}`]: { width: 190 },
        },
      },
    });

    await db
      .updateTable('collectionViews')
      .set({
        visibleColumns: Array.from({ length: 100 }, () => ({
          kind: 'title',
        })),
      })
      .where('id', '=', collection.views[0].id)
      .execute();
    await expect(
      service.createProperty(
        {
          collectionId: collection.id,
          expectedSchemaRevision: 2,
          name: 'Overflow',
          type: 'text',
          viewId: collection.views[0].id,
          expectedViewRevision: 2,
        },
        owner,
      ),
    ).rejects.toMatchObject({ status: 400 });
    const afterOverflow = await service.getCollection(collection.id, owner);
    expect(afterOverflow.schemaRevision).toBe(2);
    expect(
      afterOverflow.properties.some((property) => property.name === 'Overflow'),
    ).toBe(false);
    await db
      .updateTable('collectionViews')
      .set({
        visibleColumns: [
          { kind: 'title' },
          { kind: 'property', propertyId: estimate.id },
        ],
      })
      .where('id', '=', collection.views[0].id)
      .execute();

    const summary = await service.createProperty(
      {
        collectionId: collection.id,
        expectedSchemaRevision: 2,
        name: 'Summary',
        type: 'text',
      },
      owner,
    );
    expect(summary.schemaRevision).toBe(3);

    const priority = await service.createProperty(
      {
        collectionId: collection.id,
        expectedSchemaRevision: 3,
        name: 'Priority',
        type: 'select',
      },
      owner,
    );
    const status = await service.createProperty(
      {
        collectionId: collection.id,
        expectedSchemaRevision: 4,
        name: 'Status',
        type: 'status',
      },
      owner,
    );
    const due = await service.createProperty(
      {
        collectionId: collection.id,
        expectedSchemaRevision: 5,
        name: 'Due',
        type: 'date',
      },
      owner,
    );
    const assignee = await service.createProperty(
      {
        collectionId: collection.id,
        expectedSchemaRevision: 6,
        name: 'Assignee',
        type: 'person',
        config: { allowMultiple: false },
      },
      owner,
    );
    const high = await service.createOption(
      {
        propertyId: priority.id,
        expectedPropertyRevision: 1,
        name: 'High',
        color: 'red',
      },
      owner,
    );
    const inProgress = await service.createOption(
      {
        propertyId: status.id,
        expectedPropertyRevision: 1,
        name: 'In progress',
        color: 'blue',
        statusGroup: 'in_progress',
      },
      owner,
    );
    expect(inProgress.schemaRevision).toBe(9);
    await expect(
      service.updateOption(
        {
          optionId: inProgress.id,
          expectedRevision: 1,
          statusGroup: null,
        } as any,
        owner,
      ),
    ).rejects.toMatchObject({ status: 400 });

    const first = await service.createRecord(
      {
        collectionId: collection.id,
        expectedSchemaRevision: 9,
        title: 'First',
        initialValues: {
          [estimate.id]: '12.50',
          [summary.id]: '',
          [priority.id]: high.id,
          [status.id]: inProgress.id,
          [due.id]: '2027-03-14',
          [assignee.id]: owner.id,
        },
      },
      owner,
    );
    expect(first.page.kind).toBe('collection_record');
    const recordInfo = await service.getRecordInfo(first.page.id, owner);
    expect(recordInfo.record).toMatchObject({
      pageId: first.page.id,
      title: 'First',
      titleRevision: 0,
      canEdit: true,
    });
    expect(recordInfo.record.values[estimate.id]).toMatchObject({
      state: 'set',
      value: '12.50',
    });

    const set = await service.setValue(
      {
        collectionId: collection.id,
        recordPageId: first.page.id,
        propertyId: estimate.id,
        expectedRevision: 1,
        value: '13.2500',
      },
      owner,
    );
    expect(set).toMatchObject({ state: 'set', value: '13.2500', revision: 2 });
    const cleared = await service.setValue(
      {
        collectionId: collection.id,
        recordPageId: first.page.id,
        propertyId: estimate.id,
        expectedRevision: 2,
        clear: true,
      },
      owner,
    );
    expect(cleared).toMatchObject({ state: 'cleared', revision: 3 });
    await expect(
      service.setValue(
        {
          collectionId: collection.id,
          recordPageId: first.page.id,
          propertyId: estimate.id,
          expectedRevision: 2,
          value: '99',
        },
        owner,
      ),
    ).rejects.toMatchObject({ status: 409 });
    const reset = await service.setValue(
      {
        collectionId: collection.id,
        recordPageId: first.page.id,
        propertyId: estimate.id,
        expectedRevision: 3,
        value: '14.00',
      },
      owner,
    );
    expect(reset.revision).toBe(4);

    let rolledBackAgentPageId: string | undefined;
    await expect(
      db.transaction().execute(async (trx) => {
        const created = await service.createRecord(
          {
            collectionId: collection.id,
            expectedSchemaRevision: 9,
            title: 'Must roll back',
          },
          owner,
          {
            trx,
            actorType: 'agent',
            agentName: 'Collections verifier',
            requestKey: 'agent-rollback-create',
          },
        );
        rolledBackAgentPageId = created.page.id;
        throw new Error('agent rollback');
      }),
    ).rejects.toThrow('agent rollback');
    expect(rolledBackAgentPageId).toBeDefined();
    expect(
      await db
        .selectFrom('pages')
        .select('id')
        .where('id', '=', rolledBackAgentPageId!)
        .executeTakeFirst(),
    ).toBeUndefined();

    const agentSet = await db.transaction().execute((trx) =>
      service.setValue(
        {
          collectionId: collection.id,
          recordPageId: first.page.id,
          propertyId: estimate.id,
          expectedRevision: 4,
          value: '15.00',
        },
        owner,
        {
          trx,
          actorType: 'agent',
          agentName: 'Collections verifier',
          requestKey: 'agent-set-estimate',
        },
      ),
    );
    expect(agentSet).toMatchObject({ value: '15.00', revision: 5 });
    const agentEvent = await db
      .selectFrom('collectionEvents')
      .select(['actorType', 'agentName', 'requestKey'])
      .where('recordPageId', '=', first.page.id)
      .where('propertyId', '=', estimate.id)
      .where('committedRevision', '=', 5)
      .executeTakeFirstOrThrow();
    expect(agentEvent).toEqual({
      actorType: 'agent',
      agentName: 'Collections verifier',
      requestKey: 'agent-set-estimate',
    });

    await expect(
      service.setValue(
        {
          collectionId: collection.id,
          recordPageId: first.page.id,
          propertyId: due.id,
          expectedRevision: 1,
          value: '2027-02-30',
        },
        owner,
      ),
    ).rejects.toMatchObject({ status: 400 });

    const renamed = await service.setTitle(
      {
        collectionId: collection.id,
        recordPageId: first.page.id,
        expectedRevision: 0,
        title: 'First renamed',
      },
      owner,
    );
    expect(renamed).toEqual({ value: 'First renamed', revision: 1 });

    const second = await service.createRecord(
      {
        collectionId: collection.id,
        title: 'Second',
        initialValues: { [estimate.id]: '2', [summary.id]: null },
      },
      owner,
    );
    const secondInfo = await service.getRecordInfo(second.page.id, owner);
    expect(secondInfo.record.values[summary.id]).toBeUndefined();
    const third = await service.createRecord(
      {
        collectionId: collection.id,
        title: 'Third',
        initialValues: { [estimate.id]: '100' },
      },
      owner,
    );

    const view = collection.views[0];
    await expect(
      service.updateView(
        {
          viewId: view.id,
          expectedRevision: 2,
          name: 'Invalid numeric default',
          definition: {
            ...view.definition,
            creationDefaults: { [estimate.id]: 'twelve' },
          },
        },
        owner,
      ),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      service.updateView(
        {
          viewId: view.id,
          expectedRevision: 2,
          name: 'Unknown option default',
          definition: {
            ...view.definition,
            creationDefaults: {
              [priority.id]: '019ae890-0000-7000-8000-000000000099',
            },
          },
        },
        owner,
      ),
    ).rejects.toMatchObject({ status: 400 });
    const updatedView = await service.updateView(
      {
        viewId: view.id,
        expectedRevision: 2,
        name: 'By estimate',
        definition: {
          ...view.definition,
          visibleColumns: [
            { kind: 'title' },
            { kind: 'property', propertyId: estimate.id },
          ],
          sorts: [
            {
              field: { kind: 'property', propertyId: estimate.id },
              direction: 'asc',
            },
          ],
          summaries: [
            {
              field: { kind: 'property', propertyId: estimate.id },
              function: 'sum',
            },
          ],
        },
      },
      owner,
    );
    expect(updatedView.revision).toBe(3);

    const page1 = await service.query(
      { collectionId: collection.id, viewId: view.id, limit: 1 },
      owner,
    );
    expect(page1.total).toBe(3);
    expect(page1.rows.map((row) => row.pageId)).toEqual([second.page.id]);
    expect(page1.nextCursor).toBeTruthy();
    expect(page1.summaries).toEqual([
      {
        field: { kind: 'property', propertyId: estimate.id },
        function: 'sum',
        value: 117,
      },
    ]);
    const complete = await service.query(
      { collectionId: collection.id, viewId: view.id, limit: 100 },
      owner,
    );
    expect(complete.summaries).toEqual(page1.summaries);
    const grouped = await service.query(
      {
        collectionId: collection.id,
        viewId: view.id,
        limit: 100,
        group: { kind: 'property', propertyId: priority.id },
      },
      owner,
    );
    expect(grouped.rows.map((row) => row.pageId)).toEqual([
      first.page.id,
      second.page.id,
      third.page.id,
    ]);
    expect(grouped.groups).toEqual([
      {
        key: high.id,
        label: 'High',
        count: 1,
        summaries: [
          {
            field: { kind: 'property', propertyId: estimate.id },
            function: 'sum',
            value: 15,
          },
        ],
      },
      {
        key: null,
        label: 'Empty',
        count: 2,
        summaries: [
          {
            field: { kind: 'property', propertyId: estimate.id },
            function: 'sum',
            value: 102,
          },
        ],
      },
    ]);
    const firstResult = complete.rows.find(
      (row) => row.pageId === first.page.id,
    )!;
    expect(firstResult.values[summary.id]).toMatchObject({
      state: 'set',
      value: '',
    });
    expect(firstResult.values[priority.id]).toMatchObject({
      state: 'set',
      value: high.id,
    });
    expect(firstResult.values[status.id]).toMatchObject({
      state: 'set',
      value: inProgress.id,
    });
    expect(firstResult.values[due.id]).toMatchObject({
      state: 'set',
      value: '2027-03-14',
    });
    expect(firstResult.values[assignee.id]).toMatchObject({
      state: 'set',
      value: owner.id,
    });
    const page2 = await service.query(
      {
        collectionId: collection.id,
        viewId: view.id,
        limit: 1,
        cursor: page1.nextCursor!,
      },
      owner,
    );
    expect(page2.rows.map((row) => row.pageId)).toEqual([first.page.id]);

    const independentWrites = await Promise.all([
      service.setValue(
        {
          collectionId: collection.id,
          recordPageId: second.page.id,
          propertyId: summary.id,
          expectedRevision: 0,
          value: 'independent',
        },
        owner,
      ),
      service.setValue(
        {
          collectionId: collection.id,
          recordPageId: second.page.id,
          propertyId: due.id,
          expectedRevision: 0,
          value: '2027-06-01',
        },
        owner,
      ),
    ]);
    expect(independentWrites.map((cell) => cell.revision)).toEqual([1, 1]);

    const sameCellRace = await Promise.allSettled([
      service.setValue(
        {
          collectionId: collection.id,
          recordPageId: third.page.id,
          propertyId: estimate.id,
          expectedRevision: 1,
          value: '101',
        },
        owner,
      ),
      service.setValue(
        {
          collectionId: collection.id,
          recordPageId: third.page.id,
          propertyId: estimate.id,
          expectedRevision: 1,
          value: '102',
        },
        owner,
      ),
    ]);
    expect(
      sameCellRace.filter((result) => result.status === 'fulfilled'),
    ).toHaveLength(1);
    expect(
      sameCellRace.filter((result) => result.status === 'rejected'),
    ).toHaveLength(1);
    expect(
      (
        sameCellRace.find(
          (result) => result.status === 'rejected',
        ) as PromiseRejectedResult
      ).reason,
    ).toMatchObject({ status: 409 });

    const viewRace = await Promise.allSettled([
      service.updateView(
        {
          viewId: view.id,
          expectedRevision: 3,
          name: 'Concurrent A',
          definition: updatedView.definition,
        },
        owner,
      ),
      service.updateView(
        {
          viewId: view.id,
          expectedRevision: 3,
          name: 'Concurrent B',
          definition: updatedView.definition,
        },
        owner,
      ),
    ]);
    expect(
      viewRace.filter((result) => result.status === 'fulfilled'),
    ).toHaveLength(1);
    expect(
      viewRace.filter((result) => result.status === 'rejected'),
    ).toHaveLength(1);
    await expect(
      service.query(
        {
          collectionId: collection.id,
          viewId: view.id,
          limit: 1,
          cursor: page1.nextCursor!,
        },
        owner,
      ),
    ).rejects.toMatchObject({ status: 400 });

    const access = await db
      .insertInto('pageAccess')
      .values({
        pageId: third.page.id,
        workspaceId: workspace.id,
        spaceId: space.id,
        accessLevel: 'restricted',
        creatorId: owner.id,
      })
      .returningAll()
      .executeTakeFirstOrThrow();
    await db
      .insertInto('pagePermissions')
      .values({
        pageAccessId: access.id,
        userId: owner.id,
        role: 'writer',
        addedById: owner.id,
      })
      .execute();

    const denied = await service.query(
      { collectionId: collection.id, viewId: view.id, limit: 100 },
      deniedUser,
    );
    expect(denied.total).toBe(2);
    expect(denied.rows.some((row) => row.pageId === third.page.id)).toBe(false);
    expect(denied.summaries).toEqual([
      {
        field: { kind: 'property', propertyId: estimate.id },
        function: 'sum',
        value: 17,
      },
    ]);
    const deniedEvents = await service.events(
      { collectionId: collection.id, limit: 100 },
      deniedUser,
    );
    expect(
      deniedEvents.some((event) => event.recordPageId === third.page.id),
    ).toBe(false);
    const ownerEvents = await service.events(
      { collectionId: collection.id, limit: 100 },
      owner,
    );
    expect(
      ownerEvents.some((event) => event.recordPageId === third.page.id),
    ).toBe(true);

    const orphanedRecord = await service.createRecord(
      {
        collectionId: collection.id,
        title: 'Orphaned secret history',
        initialValues: { [estimate.id]: '999999' },
      },
      owner,
    );
    const orphanedEvent = await db
      .selectFrom('collectionEvents')
      .select(['id', 'recordPageId'])
      .where('collectionId', '=', collection.id)
      .where('recordPageId', '=', orphanedRecord.page.id)
      .where('operation', '=', 'record.created')
      .executeTakeFirstOrThrow();
    await db
      .deleteFrom('pages')
      .where('id', '=', orphanedRecord.page.id)
      .execute();
    expect(
      await db
        .selectFrom('collectionEvents')
        .select('recordPageId')
        .where('id', '=', orphanedEvent.id)
        .executeTakeFirstOrThrow(),
    ).toEqual({ recordPageId: null });
    const deniedAfterPermanentDelete = await service.events(
      { collectionId: collection.id, limit: 100 },
      deniedUser,
    );
    expect(
      deniedAfterPermanentDelete.some((event) => event.id === orphanedEvent.id),
    ).toBe(false);

    await service.setValue(
      {
        collectionId: collection.id,
        recordPageId: third.page.id,
        propertyId: estimate.id,
        expectedRevision: 2,
        value: '100',
      },
      owner,
    );
    const exactSet = await service.setValue(
      {
        collectionId: collection.id,
        recordPageId: first.page.id,
        propertyId: estimate.id,
        expectedRevision: 5,
        value: '9007199254740993',
      },
      owner,
    );
    expect(exactSet.revision).toBe(6);
    const exactSummary = await service.query(
      { collectionId: collection.id, viewId: view.id, limit: 100 },
      owner,
    );
    expect(exactSummary.summaries[0].value).toBe('9007199254741095');

    const uniqueOne = await service.createRecord(
      {
        collectionId: collection.id,
        title: 'Numeric unique one',
        initialValues: { [estimate.id]: '1' },
      },
      owner,
    );
    const uniqueEquivalent = await service.createRecord(
      {
        collectionId: collection.id,
        title: 'Numeric unique equivalent',
        initialValues: { [estimate.id]: '1.0' },
      },
      owner,
    );
    const currentUniqueView = (
      await service.getCollection(collection.id, owner)
    ).views.find((candidate) => candidate.id === view.id)!;
    const uniqueView = await service.updateView(
      {
        viewId: currentUniqueView.id,
        expectedRevision: currentUniqueView.revision,
        name: currentUniqueView.name,
        definition: {
          ...currentUniqueView.definition,
          summaries: [
            {
              field: { kind: 'property', propertyId: estimate.id },
              function: 'unique',
            },
          ],
        },
      },
      owner,
    );
    const uniqueSummary = await service.query(
      { collectionId: collection.id, viewId: view.id, limit: 100 },
      owner,
    );
    expect(uniqueSummary.summaries).toEqual([
      {
        field: { kind: 'property', propertyId: estimate.id },
        function: 'unique',
        value: 4,
      },
    ]);
    await service.updateView(
      {
        viewId: uniqueView.id,
        expectedRevision: uniqueView.revision,
        name: uniqueView.name,
        definition: {
          ...uniqueView.definition,
          summaries: [
            {
              field: { kind: 'property', propertyId: estimate.id },
              function: 'sum',
            },
          ],
        },
      },
      owner,
    );
    await db
      .deleteFrom('pages')
      .where('id', 'in', [uniqueOne.page.id, uniqueEquivalent.page.id])
      .execute();

    const resetExactValue = await service.setValue(
      {
        collectionId: collection.id,
        recordPageId: first.page.id,
        propertyId: estimate.id,
        expectedRevision: 6,
        value: '15',
      },
      owner,
    );
    expect(resetExactValue.revision).toBe(7);

    const archiveRace = await Promise.allSettled([
      service.archiveRecord(
        { collectionId: collection.id, recordPageId: first.page.id },
        owner,
      ),
      service.archiveRecord(
        { collectionId: collection.id, recordPageId: first.page.id },
        owner,
      ),
    ]);
    expect(
      archiveRace.filter((result) => result.status === 'fulfilled'),
    ).toHaveLength(1);
    expect(
      archiveRace.filter((result) => result.status === 'rejected'),
    ).toHaveLength(1);
    await expect(
      service.setValue(
        {
          collectionId: collection.id,
          recordPageId: first.page.id,
          propertyId: estimate.id,
          expectedRevision: 7,
          value: '999',
        },
        owner,
      ),
    ).rejects.toMatchObject({ status: 404 });
    await expect(
      service.setTitle(
        {
          collectionId: collection.id,
          recordPageId: first.page.id,
          expectedRevision: 1,
          title: 'Archived records cannot change',
        },
        owner,
      ),
    ).rejects.toMatchObject({ status: 404 });

    const afterRecordArchive = await service.query(
      { collectionId: collection.id, viewId: view.id, limit: 100 },
      owner,
    );
    expect(afterRecordArchive.total).toBe(2);
    const restoreRace = await Promise.allSettled([
      service.restoreRecord(
        { collectionId: collection.id, recordPageId: first.page.id },
        owner,
      ),
      service.restoreRecord(
        { collectionId: collection.id, recordPageId: first.page.id },
        owner,
      ),
    ]);
    expect(
      restoreRace.filter((result) => result.status === 'fulfilled'),
    ).toHaveLength(1);
    expect(
      restoreRace.filter((result) => result.status === 'rejected'),
    ).toHaveLength(1);
    const afterRecordRestore = await service.query(
      { collectionId: collection.id, viewId: view.id, limit: 100 },
      owner,
    );
    expect(afterRecordRestore.total).toBe(3);

    await service.archiveRecord(
      { collectionId: collection.id, recordPageId: third.page.id },
      owner,
    );
    const individuallyArchived = await db
      .selectFrom('pages')
      .select('deletedAt')
      .where('id', '=', third.page.id)
      .executeTakeFirstOrThrow();
    const individuallyArchivedAt = individuallyArchived.deletedAt;
    expect(individuallyArchivedAt).toBeTruthy();
    if (!individuallyArchivedAt) {
      throw new Error('Expected the record to be individually archived');
    }

    await service.archiveCollection(
      { collectionId: collection.id, expectedSchemaRevision: 9 },
      owner,
      workspace,
    );
    await expect(
      service.getCollection(collection.id, owner),
    ).rejects.toMatchObject({
      status: 404,
    });
    await expect(
      service.getRecordInfo(first.page.id, owner),
    ).rejects.toMatchObject({ status: 404 });
    const archivedSubtree = await db
      .selectFrom('pages')
      .select(['id', 'deletedAt'])
      .where('id', 'in', [first.page.id, second.page.id, third.page.id])
      .execute();
    const archivedById = new Map(
      archivedSubtree.map((item) => [item.id, item.deletedAt?.valueOf()]),
    );
    expect(archivedById.get(first.page.id)).toBe(
      archivedById.get(second.page.id),
    );
    expect(archivedById.get(first.page.id)).not.toBe(
      individuallyArchivedAt.valueOf(),
    );
    expect(archivedById.get(third.page.id)).toBe(
      individuallyArchivedAt.valueOf(),
    );

    await db
      .updateTable('collections')
      .set({ schemaRevision: 10 })
      .where('id', '=', collection.id)
      .execute();
    const collectionRepo = (service as any).collections;
    const originalFindById = collectionRepo.findById.bind(collectionRepo);
    let restoreFindCalls = 0;
    const restoreFindSpy = jest
      .spyOn(collectionRepo, 'findById')
      .mockImplementation(async (...args: any[]) => {
        const result = await originalFindById(...args);
        restoreFindCalls += 1;
        return restoreFindCalls === 1 && result
          ? { ...result, schemaRevision: 9 }
          : result;
      });
    await expect(
      service.restoreCollection(
        { collectionId: collection.id, expectedSchemaRevision: 9 },
        owner,
        workspace,
      ),
    ).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'COLLECTION_SCHEMA_CONFLICT' }),
    });
    restoreFindSpy.mockRestore();
    await db
      .updateTable('collections')
      .set({ schemaRevision: 9 })
      .where('id', '=', collection.id)
      .execute();

    const restoredCollection = await service.restoreCollection(
      { collectionId: collection.id, expectedSchemaRevision: 9 },
      owner,
      workspace,
    );
    expect(restoredCollection.id).toBe(collection.id);
    expect(ws.emitPageScopedEvent).toHaveBeenCalledWith(
      space.id,
      collection.page.id,
      expect.objectContaining({ reason: 'collection.restored' }),
    );
    const restoredSubtree = await db
      .selectFrom('pages')
      .select(['id', 'deletedAt'])
      .where('id', 'in', [first.page.id, second.page.id, third.page.id])
      .execute();
    const restoredById = new Map(
      restoredSubtree.map((item) => [item.id, item.deletedAt?.valueOf()]),
    );
    expect(restoredById.get(first.page.id)).toBeUndefined();
    expect(restoredById.get(second.page.id)).toBeUndefined();
    expect(restoredById.get(third.page.id)).toBe(
      individuallyArchivedAt.valueOf(),
    );
    await service.restoreRecord(
      { collectionId: collection.id, recordPageId: third.page.id },
      owner,
    );

    const clearedSummary = await service.setValue(
      {
        collectionId: collection.id,
        recordPageId: first.page.id,
        propertyId: summary.id,
        expectedRevision: 1,
        clear: true,
      },
      owner,
    );
    expect(clearedSummary).toMatchObject({ state: 'cleared', revision: 2 });

    const csvExport = await service.exportCsv(collection.id, owner);
    expect(csvExport.csv).toContain(`Estimate [${estimate.id}]`);
    expect(csvExport.recordCount).toBe(3);
    expect(csvExport.lossReport).toEqual(
      expect.arrayContaining([expect.stringContaining('explicit clears')]),
    );

    const invalidPreview = await service.previewCsv(
      {
        collectionId: collection.id,
        csv: `Title,Due [${due.id}]\nBroken,2027-02-30`,
      },
      owner,
    );
    expect(invalidPreview.valid).toBe(false);
    await expect(
      service.commitImport(
        {
          stageId: invalidPreview.stageId,
          expectedSchemaRevision: invalidPreview.expectedSchemaRevision,
        },
        owner,
        workspace,
      ),
    ).rejects.toMatchObject({ status: 400 });

    const validPreview = await service.previewCsv(
      {
        collectionId: collection.id,
        csv: `Title,Summary [${summary.id}],Estimate [${estimate.id}],Due [${due.id}]\nImported,from csv,7.75,2027-05-01`,
      },
      owner,
    );
    expect(validPreview).toMatchObject({ valid: true, recordCount: 1 });
    const csvCommit = await service.commitImport(
      {
        stageId: validPreview.stageId,
        expectedSchemaRevision: validPreview.expectedSchemaRevision,
      },
      owner,
      workspace,
    );
    expect(csvCommit).toMatchObject({ committed: true, records: 1 });

    const formulaRecord = await service.createRecord(
      {
        collectionId: collection.id,
        title: '=2+2',
        initialValues: { [summary.id]: '+3+3' },
      },
      owner,
    );
    const formulaSafeCsv = await service.exportCsv(collection.id, owner);
    expect(formulaSafeCsv.csv).toContain("'=2+2");
    expect(formulaSafeCsv.csv).toContain("'+3+3");
    expect(formulaSafeCsv.lossReport).toEqual(
      expect.arrayContaining([expect.stringContaining('spreadsheet formulas')]),
    );
    await db
      .deleteFrom('pages')
      .where('id', '=', formulaRecord.page.id)
      .execute();

    const collectionDescription = {
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [{ type: 'text', text: 'Canonical Collection description' }],
        },
      ],
    };
    await db
      .updateTable('pages')
      .set({
        content: collectionDescription,
        textContent: 'Canonical Collection description',
      })
      .where('id', '=', collection.page.id)
      .execute();

    const canonical = await service.exportCanonicalArchive(
      collection.id,
      owner,
    );
    expect(canonical).toMatchObject({
      format: 'wrenlore.collection',
      version: 1,
      collection: {
        id: collection.id,
        schemaRevision: 9,
      },
    });
    expect(canonical.collection.records).toHaveLength(5);
    expect(
      canonical.collection.records.find(
        (record) => record.page.id === emptySchemaRecord.page.id,
      ),
    ).toMatchObject({
      archivedAt: expect.any(String),
    });
    expect(canonical.collection.page).toMatchObject({
      content: collectionDescription,
      textContent: 'Canonical Collection description',
    });
    const noActiveViewCanonical = structuredClone(canonical) as any;
    for (const archivedView of noActiveViewCanonical.collection.views) {
      archivedView.archivedAt = '2026-12-01T10:00:00.000Z';
    }
    const noActiveViewPreview = await service.previewCanonicalArchive(
      {
        spaceId: space.id,
        archive: noActiveViewCanonical,
        expectedSchemaRevision: canonical.collection.schemaRevision,
      },
      owner,
    );
    expect(noActiveViewPreview.valid).toBe(false);
    expect(noActiveViewPreview.issues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          message: expect.stringContaining('at least one active view'),
        }),
      ]),
    );

    const invalidCanonical = structuredClone(canonical) as any;
    const invalidNumberValue = invalidCanonical.collection.records
      .flatMap((record: any) => record.values)
      .find((value: any) => value.propertyId === estimate.id);
    invalidNumberValue.numberValue = null;
    invalidNumberValue.textValue = 'wrong typed column';
    const invalidCanonicalPreview = await service.previewCanonicalArchive(
      {
        spaceId: space.id,
        archive: invalidCanonical,
        expectedSchemaRevision: canonical.collection.schemaRevision,
      },
      owner,
    );
    expect(invalidCanonicalPreview.valid).toBe(false);
    expect(invalidCanonicalPreview.issues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          message: expect.stringContaining('invalid typed storage'),
        }),
      ]),
    );
    await expect(
      service.commitImport(
        {
          stageId: invalidCanonicalPreview.stageId,
          expectedSchemaRevision:
            invalidCanonicalPreview.expectedSchemaRevision,
        },
        owner,
        workspace,
      ),
    ).rejects.toMatchObject({ status: 400 });

    const missingRecordPageCanonical = structuredClone(canonical) as any;
    missingRecordPageCanonical.collection.records[0].page = null;
    const missingRecordPagePreview = await service.previewCanonicalArchive(
      {
        spaceId: space.id,
        archive: missingRecordPageCanonical,
        expectedSchemaRevision: canonical.collection.schemaRevision,
      },
      owner,
    );
    expect(missingRecordPagePreview.valid).toBe(false);

    const missingRecordSlugCanonical = structuredClone(canonical) as any;
    delete missingRecordSlugCanonical.collection.records[0].page.slugId;
    const missingRecordSlugPreview = await service.previewCanonicalArchive(
      {
        spaceId: space.id,
        archive: missingRecordSlugCanonical,
        expectedSchemaRevision: canonical.collection.schemaRevision,
      },
      owner,
    );
    expect(missingRecordSlugPreview.valid).toBe(false);

    const invalidCollectionBodyCanonical = structuredClone(canonical) as any;
    invalidCollectionBodyCanonical.collection.page.content = {
      type: 'doc',
      content: 'not-an-array',
    };
    const invalidCollectionBodyPreview = await service.previewCanonicalArchive(
      {
        spaceId: space.id,
        archive: invalidCollectionBodyCanonical,
        expectedSchemaRevision: canonical.collection.schemaRevision,
      },
      owner,
    );
    expect(invalidCollectionBodyPreview.valid).toBe(false);
    expect(invalidCollectionBodyPreview.issues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          message: expect.stringContaining('valid ProseMirror JSON'),
        }),
      ]),
    );

    const invalidRecordBodyCanonical = structuredClone(canonical) as any;
    invalidRecordBodyCanonical.collection.records[0].page.content = {
      type: 'doc',
      content: 'not-an-array',
    };
    const invalidRecordBodyPreview = await service.previewCanonicalArchive(
      {
        spaceId: space.id,
        archive: invalidRecordBodyCanonical,
        expectedSchemaRevision: canonical.collection.schemaRevision,
      },
      owner,
    );
    expect(invalidRecordBodyPreview.valid).toBe(false);
    expect(invalidRecordBodyPreview.issues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          message: expect.stringContaining('valid ProseMirror JSON'),
        }),
      ]),
    );

    const invalidSelectGroupCanonical = structuredClone(canonical) as any;
    const invalidSelectProperty =
      invalidSelectGroupCanonical.collection.properties.find(
        (property: any) => property.id === priority.id,
      );
    invalidSelectProperty.options[0].statusGroup = 'in_progress';
    const invalidSelectGroupPreview = await service.previewCanonicalArchive(
      {
        spaceId: space.id,
        archive: invalidSelectGroupCanonical,
        expectedSchemaRevision: canonical.collection.schemaRevision,
      },
      owner,
    );
    expect(invalidSelectGroupPreview.valid).toBe(false);
    expect(invalidSelectGroupPreview.issues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          message: expect.stringContaining('cannot have a status group'),
        }),
      ]),
    );

    await db
      .updateTable('users')
      .set({ deactivatedAt: new Date() })
      .where('id', '=', deniedUser.id)
      .execute();
    const inactivePersonCanonical = structuredClone(canonical) as any;
    const inactivePersonValue = inactivePersonCanonical.collection.records
      .flatMap((record: any) => record.values)
      .find((value: any) => value.propertyId === assignee.id);
    inactivePersonValue.personUserId = deniedUser.id;
    const inactivePersonPreview = await service.previewCanonicalArchive(
      {
        spaceId: space.id,
        archive: inactivePersonCanonical,
        expectedSchemaRevision: canonical.collection.schemaRevision,
      },
      owner,
    );
    expect(inactivePersonPreview.valid).toBe(false);
    expect(inactivePersonPreview.issues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          message: expect.stringContaining('not an active user'),
        }),
      ]),
    );

    await db
      .updateTable('users')
      .set({ deactivatedAt: null })
      .where('id', '=', deniedUser.id)
      .execute();
    const commitRaceCanonical = structuredClone(canonical) as any;
    const commitRacePersonValue = commitRaceCanonical.collection.records
      .flatMap((record: any) => record.values)
      .find((value: any) => value.propertyId === assignee.id);
    commitRacePersonValue.personUserId = deniedUser.id;
    const commitRacePreview = await service.previewCanonicalArchive(
      {
        spaceId: space.id,
        archive: commitRaceCanonical,
        expectedSchemaRevision: canonical.collection.schemaRevision,
      },
      owner,
    );
    expect(commitRacePreview.valid).toBe(true);
    await db
      .updateTable('users')
      .set({ deactivatedAt: new Date() })
      .where('id', '=', deniedUser.id)
      .execute();
    await expect(
      service.commitImport(
        {
          stageId: commitRacePreview.stageId,
          expectedSchemaRevision: commitRacePreview.expectedSchemaRevision,
        },
        owner,
        workspace,
      ),
    ).rejects.toMatchObject({
      status: 400,
      response: expect.objectContaining({
        message: expect.stringContaining('current workspace users'),
      }),
    });

    const eventsBeforeRoundTrip = await service.events(
      { collectionId: collection.id, limit: 100 },
      owner,
    );
    for (const operation of [
      'value.cleared',
      'view.updated',
      'record.archived',
      'record.restored',
      'collection.archived',
      'collection.restored',
      'import.csv.committed',
    ]) {
      expect(
        eventsBeforeRoundTrip.some((event) => event.operation === operation),
      ).toBe(true);
    }
    const canonicalPreview = await service.previewCanonicalArchive(
      {
        spaceId: space.id,
        archive: canonical,
        expectedSchemaRevision: canonical.collection.schemaRevision,
      },
      owner,
    );
    expect(canonicalPreview.valid).toBe(true);

    const canonicalPageIds = canonical.collection.records.map(
      (record) => record.page.id,
    );
    const activeCanonicalPageIds = canonical.collection.records
      .filter((record) => !record.archivedAt)
      .map((record) => record.page.id);
    await db.deleteFrom('pages').where('id', 'in', canonicalPageIds).execute();
    await db.deleteFrom('pages').where('id', '=', collection.page.id).execute();

    const canonicalCommit = await service.commitImport(
      {
        stageId: canonicalPreview.stageId,
        expectedSchemaRevision: canonicalPreview.expectedSchemaRevision,
      },
      owner,
      workspace,
    );
    expect(canonicalCommit).toMatchObject({
      committed: true,
      collectionId: collection.id,
    });
    const roundTripped = await service.query(
      { collectionId: collection.id, limit: 100 },
      owner,
    );
    expect(roundTripped.total).toBe(4);
    const roundTrippedCollectionPage = await db
      .selectFrom('pages')
      .select(['content', 'textContent'])
      .where('id', '=', collection.page.id)
      .executeTakeFirstOrThrow();
    expect(roundTrippedCollectionPage).toEqual({
      content: collectionDescription,
      textContent: 'Canonical Collection description',
    });
    expect(roundTripped.rows.map((row) => row.pageId).sort()).toEqual(
      activeCanonicalPageIds.sort(),
    );
    const roundTrippedArchivedRecord = await db
      .selectFrom('pages')
      .select(['deletedAt', 'kind'])
      .where('id', '=', emptySchemaRecord.page.id)
      .executeTakeFirstOrThrow();
    expect(roundTrippedArchivedRecord).toMatchObject({
      deletedAt: expect.any(Date),
      kind: 'collection_record',
    });
    const restoredFirst = roundTripped.rows.find(
      (row) => row.pageId === first.page.id,
    )!;
    expect(restoredFirst.values[summary.id]).toMatchObject({
      state: 'cleared',
      revision: 2,
    });
    const searchProjection = await db
      .selectFrom('pages')
      .select('collectionSearchText')
      .where('id', '=', first.page.id)
      .executeTakeFirstOrThrow();
    expect(searchProjection.collectionSearchText).toContain('Priority: High');

    const importedEvents = await service.events(
      { collectionId: collection.id, limit: 100 },
      owner,
    );
    expect(
      importedEvents.some(
        (event) => event.operation === 'import.canonical.committed',
      ),
    ).toBe(true);

    await sql`
      with inserted as (
        insert into pages (
          slug_id, title, position, parent_page_id, space_id, workspace_id,
          creator_id, last_updated_by_id, kind
        )
        select
          'scale-' || lpad(series::text, 5, '0'),
          'Scale record ' || lpad(series::text, 5, '0'),
          'scale-' || lpad(series::text, 5, '0'),
          ${collection.page.id}, ${space.id}, ${workspace.id}, ${owner.id},
          ${owner.id}, 'collection_record'
        from generate_series(1, 10000) as series
        returning id, slug_id
      )
      insert into collection_records (collection_id, page_id, position, created_by_id)
      select ${collection.id}, id, slug_id, ${owner.id} from inserted
    `.execute(db);
    await sql`
      insert into collection_values (
        collection_id, record_page_id, property_id, value_type, is_set,
        number_value, revision, updated_by_id
      )
      select
        ${collection.id}, record.page_id, ${estimate.id}, 'number', true,
        substring(page.slug_id from 7)::numeric, 1, ${owner.id}
      from collection_records record
      join pages page on page.id = record.page_id
      where record.collection_id = ${collection.id}
        and page.slug_id like 'scale-%'
    `.execute(db);

    const scaleStarted = Date.now();
    const scaleResult = await service.query(
      { collectionId: collection.id, viewId: view.id, limit: 100 },
      owner,
    );
    const scaleElapsedMs = Date.now() - scaleStarted;
    expect(scaleResult.total).toBe(10_004);
    expect(scaleResult.rows).toHaveLength(100);
    expect(scaleResult.summaries).toEqual([
      expect.objectContaining({
        field: { kind: 'property', propertyId: estimate.id },
        function: 'sum',
        value: expect.any(Number),
      }),
    ]);
    expect(Number(scaleResult.summaries[0].value)).toBeGreaterThan(50_005_000);
    expect(scaleElapsedMs).toBeLessThan(5_000);
    const scalePage = await db
      .selectFrom('pages')
      .select('id')
      .where('slugId', '=', 'scale-05000')
      .executeTakeFirstOrThrow();
    const scaleEdit = await service.setValue(
      {
        collectionId: collection.id,
        recordPageId: scalePage.id,
        propertyId: estimate.id,
        expectedRevision: 1,
        value: '5000.50',
      },
      owner,
    );
    expect(scaleEdit.revision).toBe(2);
    expect(ws.emitPageScopedEvent).toHaveBeenCalledWith(
      space.id,
      collection.page.id,
      expect.objectContaining({
        operation: 'collectionInvalidated',
        recordPageId: scalePage.id,
      }),
    );

    await sql`
      with inserted as (
        insert into pages (
          slug_id, title, position, parent_page_id, space_id, workspace_id,
          creator_id, last_updated_by_id, kind
        )
        select
          'overflow-' || lpad(series::text, 5, '0'),
          'Overflow record ' || lpad(series::text, 5, '0'),
          'overflow-' || lpad(series::text, 5, '0'),
          ${collection.page.id}, ${space.id}, ${workspace.id}, ${owner.id},
          ${owner.id}, 'collection_record'
        from generate_series(1, 15000) as series
        returning id, slug_id
      )
      insert into collection_records (collection_id, page_id, position, created_by_id)
      select ${collection.id}, id, slug_id, ${owner.id} from inserted
    `.execute(db);
    await expect(
      service.query(
        { collectionId: collection.id, viewId: view.id, limit: 100 },
        owner,
      ),
    ).rejects.toMatchObject({
      response: expect.objectContaining({
        code: 'COLLECTION_QUERY_CAPACITY_EXCEEDED',
      }),
    });
    await db
      .deleteFrom('pages')
      .where('workspaceId', '=', workspace.id)
      .where('slugId', 'like', 'overflow-%')
      .execute();

    // Retained in CI logs as a concrete 10,000-record scale signal.
    console.info(`COLLECTION_SCALE_10000_QUERY_MS=${scaleElapsedMs}`);
  });

  describe('PR A — schema lock invariants (archive vs view save)', () => {
    let db2: Kysely<any>;
    let serviceB: CollectionService;
    const restored: Array<() => void> = [];

    const viewDefinition = (view: any, overrides: Record<string, unknown>) => ({
      definitionVersion: 1,
      layout: 'table',
      visibleColumns: view.definition.visibleColumns,
      columnConfig: view.definition.columnConfig,
      filters: view.definition.filters,
      sorts: view.definition.sorts,
      summaries: view.definition.summaries,
      pageSize: view.definition.pageSize,
      ...overrides,
    });

    const makeCollection = async (svc: CollectionService, title: string) => {
      const collection = await svc.createCollection(
        { title, spaceId: space.id },
        owner,
        workspace,
      );
      const property = await svc.createProperty(
        {
          collectionId: collection.id,
          expectedSchemaRevision: collection.schemaRevision,
          name: 'Priority',
          type: 'text',
        },
        owner,
      );
      return { collection, property, view: collection.views[0] };
    };

    beforeAll(async () => {
      db2 = new Kysely<any>({
        dialect: new PostgresJSDialect({
          postgres: postgres(process.env.COLLECTION_INTEGRATION_DB!),
        }),
        plugins: [new CamelCasePlugin()],
      });
      const pageRepoB = {
        findById: async (pageId: string, opts?: { trx?: Kysely<any> }) =>
          (opts?.trx ?? db2)
            .selectFrom('pages')
            .selectAll()
            .where('id', '=', pageId)
            .executeTakeFirst(),
        updatePage: async (data: any, pageId: string, trx?: Kysely<any>) =>
          (trx ?? db2)
            .updateTable('pages')
            .set({ ...data, updatedAt: new Date() })
            .where('id', '=', pageId)
            .execute(),
      };
      const pageServiceB = {
        create: async (
          userId: string,
          workspaceId: string,
          dto: any,
          trx: Kysely<any>,
          kind: string,
        ) => {
          slugCounter += 1;
          return trx
            .insertInto('pages')
            .values({
              slugId: `collection-test-b-${slugCounter}`,
              title: dto.title ?? '',
              position: `b${slugCounter}`,
              parentPageId: dto.parentPageId ?? null,
              spaceId: dto.spaceId,
              creatorId: userId,
              workspaceId,
              lastUpdatedById: userId,
              kind,
            })
            .returningAll()
            .executeTakeFirstOrThrow();
        },
        notifyCreated: jest.fn(),
      };
      serviceB = new CollectionService(
        db2 as any,
        new CollectionRepo(db2 as any),
        pageRepoB as any,
        { scheduleHistory: jest.fn() } as any,
        {
          filterAccessiblePageIdsWithPermissions: jest.fn(async (ids: string[]) =>
            ids.map((id) => ({ id, canEdit: true, hasAnyRestriction: false })),
          ),
        } as any,
        pageServiceB as any,
        {
          validateCanEdit: jest.fn().mockResolvedValue({ hasRestriction: false }),
          validateCanViewWithPermissions: jest
            .fn()
            .mockResolvedValue({ canEdit: true, hasRestriction: false }),
        } as any,
        {
          createForUser: jest.fn().mockResolvedValue({
            can: () => true,
            cannot: () => false,
          }),
        } as any,
        { emitPageScopedEvent: jest.fn() } as any,
        { getAppSecret: () => 'collections-test-secret' } as any,
        { log: jest.fn(), logWithContext: jest.fn() } as any,
      );
    });

    afterEach(() => {
      while (restored.length > 0) restored.pop()!();
    });

    afterAll(async () => {
      await db2.destroy();
    });

    const gateRepo = (
      repo: any,
      method: string,
      shouldGate: (...args: any[]) => boolean = (...args) =>
        args[1] === undefined,
    ) => {
      const original = repo[method].bind(repo);
      let reached: () => void = () => undefined;
      let release: () => void = () => undefined;
      const reachedPromise = new Promise<void>((resolve) => {
        reached = resolve;
      });
      const releasePromise = new Promise<void>((resolve) => {
        release = resolve;
      });
      let armed = true;
      repo[method] = async (...args: any[]) => {
        const row = await original(...args);
        if (armed && shouldGate(...args)) {
          armed = false;
          reached();
          await releasePromise;
        }
        return row;
      };
      restored.push(() => {
        repo[method] = original;
        release();
      });
      return { reachedPromise, release };
    };

    // Proves the second writer is queued on the collections row lock inside
    // PostgreSQL, so the passing assertion reflects real serialization and
    // not read timing.
    const assertCollectionLockWait = async (onDb: Kysely<any>) => {
      for (let attempt = 0; attempt < 100; attempt += 1) {
        const row = await onDb
          .selectFrom('pg_stat_activity')
          .select(sql`count(*)::int`.as('waiting'))
          .where('wait_event_type', '=', 'Lock')
          .where('wait_event', '=', 'transactionid')
          .where('query', 'like', '%collections%for %update%')
          .where('pid', '!=', sql`pg_backend_pid()`)
          .executeTakeFirstOrThrow();
        if (Number(row.waiting) > 0) return;
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      throw new Error('No PostgreSQL lock wait observed on the collections row');
    };

    // Backend PID of the paused first writer: the only idle-in-transaction
    // session while the test is between its two synchronized steps.
    const findIdleTxnPid = async (onDb: Kysely<any>, queryPattern: string) => {
      for (let attempt = 0; attempt < 100; attempt += 1) {
        const row = await onDb
          .selectFrom('pg_stat_activity')
          .select('pid')
          .where('state', 'like', 'idle in transaction%')
          .where('query', 'like', queryPattern)
          .where('pid', '!=', sql`pg_backend_pid()`)
          .executeTakeFirst();
        if (row) return Number(row.pid);
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      throw new Error(`No idle-in-transaction backend matching ${queryPattern}`);
    };

    // Proves the second writer is queued on the first writer's transaction
    // (pg_blocking_pids) before the first writer is released, so the test
    // exercises the real interleaving instead of a fixed delay.
    const assertBlockedBy = async (
      onDb: Kysely<any>,
      blockerPid: number,
      blockedQuery: string,
    ) => {
      for (let attempt = 0; attempt < 100; attempt += 1) {
        const row = await onDb
          .selectFrom('pg_stat_activity')
          .select(['pid', sql`pg_blocking_pids(pid)::int[]`.as('blockers')])
          .where('wait_event_type', '=', 'Lock')
          .where('wait_event', '=', 'transactionid')
          .where('query', 'like', blockedQuery)
          .where('pid', '!=', sql`pg_backend_pid()`)
          .executeTakeFirst();
        if (row && (row.blockers as number[]).includes(blockerPid)) return;
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      throw new Error(
        `pg_blocking_pids() never reported ${blockerPid} blocking ${blockedQuery}`,
      );
    };

    it('blocks archiving a property referenced only by creationDefaults', async () => {
      const { collection, property, view } = await makeCollection(
        service,
        'Defaults guard',
      );
      await service.updateView({
        viewId: view.id,
        expectedRevision: view.revision,
        name: 'Table',
        definition: viewDefinition(view, {
          creationDefaults: { [property.id]: 'low' },
        }),
      } as any, owner);

      await expect(
        service.archiveProperty(
          { propertyId: property.id, expectedRevision: property.revision },
          owner,
        ),
      ).rejects.toMatchObject({
        response: {
          code: 'COLLECTION_PROPERTY_IN_USE',
          propertyId: property.id,
          dependentViews: [
            { id: view.id, name: 'Table', revision: expect.any(Number) },
          ],
          references: [{ viewId: view.id, kind: 'creationDefault' }],
        },
      });

      const rows = await service.query({ collectionId: collection.id }, owner);
      expect(rows.rows).toEqual([]);
    });

    it('rejects a view update that references an archived property', async () => {
      const { collection, property, view } = await makeCollection(
        service,
        'Archive first sequential',
      );
      await service.archiveProperty(
        { propertyId: property.id, expectedRevision: property.revision },
        owner,
      );
      await expect(
        service.updateView({
          viewId: view.id,
          expectedRevision: view.revision,
          name: 'Table',
          definition: viewDefinition(view, {
            visibleColumns: [{ kind: 'title' }, { kind: 'property', propertyId: property.id }],
          }),
        } as any, owner),
      ).rejects.toThrow(/does not belong to this Collection/);

      const rows = await service.query({ collectionId: collection.id }, owner);
      expect(rows.rows).toEqual([]);
    });

    it('re-checks view dependencies under the collection lock when the view commits first', async () => {
      const { collection, property, view } = await makeCollection(
        serviceB,
        'Race view wins',
      );
      // Pause the view save inside its transaction, after it has taken the
      // collections lock and read the active properties. The archive must
      // queue on the held lock; when the view save resumes and commits its
      // reference, the archive re-reads views under the lock and refuses.
      const { reachedPromise, release } = gateRepo(
        (serviceB as any).collections,
        'listProperties',
        (_id: string, _include: boolean, trx: any) => trx !== undefined,
      );

      const viewPromise = serviceB.updateView({
        viewId: view.id,
        expectedRevision: view.revision,
        name: 'Table',
        definition: viewDefinition(view, {
          visibleColumns: [
            { kind: 'title' },
            { kind: 'property', propertyId: property.id },
          ],
        }),
      } as any, owner);
      await reachedPromise;

      const archivePromise = service.archiveProperty(
        { propertyId: property.id, expectedRevision: property.revision },
        owner,
      );
      await assertCollectionLockWait(db);

      release();
      await expect(archivePromise).rejects.toMatchObject({
        response: {
          code: 'COLLECTION_PROPERTY_IN_USE',
          references: [{ viewId: view.id, kind: 'visibleColumn' }],
        },
      });
      await viewPromise;

      const rows = await service.query({ collectionId: collection.id }, owner);
      expect(rows.rows).toEqual([]);
    });

    it('re-checks property activity under the collection lock when the archive commits first', async () => {
      const { collection, property, view } = await makeCollection(
        service,
        'Race archive wins',
      );
      // Pause the archive inside its transaction, after it has taken the
      // collections lock and read the dependent views. The view save must
      // queue on the held lock; when the archive resumes and commits, the
      // view save re-reads properties under the lock and rejects.
      const { reachedPromise, release } = gateRepo(
        (service as any).collections,
        'listViews',
        (_id: string, _include: boolean, trx: any) => trx !== undefined,
      );

      const archivePromise = service.archiveProperty(
        { propertyId: property.id, expectedRevision: property.revision },
        owner,
      );
      await reachedPromise;

      const viewPromise = serviceB.updateView({
        viewId: view.id,
        expectedRevision: view.revision,
        name: 'Table',
        definition: viewDefinition(view, {
          visibleColumns: [
            { kind: 'title' },
            { kind: 'property', propertyId: property.id },
          ],
        }),
      } as any, owner);
      await assertCollectionLockWait(db2);

      release();
      await expect(viewPromise).rejects.toThrow(
        /does not belong to this Collection/,
      );
      await archivePromise;

      const rows = await serviceB.query({ collectionId: collection.id }, owner);
      expect(rows.rows).toEqual([]);
    });

    const gateRepoBefore = (
      repo: any,
      method: string,
      shouldGate: (...args: any[]) => boolean = (trxIndex: number) => true,
    ) => {
      const original = repo[method].bind(repo);
      let reached: () => void = () => undefined;
      let release: () => void = () => undefined;
      const reachedPromise = new Promise<void>((resolve) => {
        reached = resolve;
      });
      const releasePromise = new Promise<void>((resolve) => {
        release = resolve;
      });
      let armed = true;
      repo[method] = async (...args: any[]) => {
        if (armed && shouldGate(...args)) {
          armed = false;
          reached();
          await releasePromise;
        }
        return original(...args);
      };
      restored.push(() => {
        repo[method] = original;
        release();
      });
      return { reachedPromise, release };
    };

    it('does not deadlock a cell write against a view save using the property as a default', async () => {
      const { collection, property, view } = await makeCollection(
        service,
        'Deadlock default write',
      );
      const defaultView = await service.updateView({
        viewId: view.id,
        expectedRevision: view.revision,
        name: 'Table',
        definition: viewDefinition(view, {
          creationDefaults: { [property.id]: 'low' },
        }),
      } as any, owner);
      const record = await service.createRecord({ collectionId: collection.id }, owner);

      // The cell edit holds the property FOR UPDATE and pauses just before
      // inserting the value row, whose foreign key takes FOR KEY SHARE on
      // the collections row. The view save holds the collections row and
      // waits for the same property. FOR NO KEY UPDATE on the collection
      // row keeps these compatible; FOR UPDATE deadlocks (40P01).
      const { reachedPromise, release } = gateRepoBefore(
        (service as any).collections,
        'insertValue',
        (_data: any, trx: any) => trx !== undefined,
      );

      const valuePromise = service.setValue(
        {
          collectionId: collection.id,
          recordPageId: record.page.id,
          propertyId: property.id,
          expectedRevision: 0,
          value: 'written',
        },
        owner,
      );
      await reachedPromise;

      const viewPromise = serviceB.updateView({
        viewId: view.id,
        expectedRevision: defaultView.revision,
        name: 'Table',
        definition: viewDefinition(view, {
          creationDefaults: { [property.id]: 'low' },
        }),
      } as any, owner);
      const writerPid = await findIdleTxnPid(db2, '%collection%');
      await assertBlockedBy(
        db2,
        writerPid,
        '%collection_properties%for update%',
      );

      release();
      const [valueResult, viewResult] = await Promise.allSettled([
        valuePromise,
        viewPromise,
      ]);
      expect(valueResult.status).toBe('fulfilled');
      expect(viewResult.status).toBe('fulfilled');
    });

    it('does not deadlock an option rename against a cell write selecting the option', async () => {
      const { collection, property, view } = await makeCollection(
        service,
        'Deadlock option rename',
      );
      await service.updateView({
        viewId: view.id,
        expectedRevision: view.revision,
        name: 'Table',
        definition: viewDefinition(view, {
          visibleColumns: [
            { kind: 'title' },
            { kind: 'property', propertyId: property.id },
          ],
        }),
      } as any, owner);
      const selectProperty = await service.createProperty(
        {
          collectionId: collection.id,
          expectedSchemaRevision: collection.schemaRevision + 1,
          name: 'Status',
          type: 'select',
        },
        owner,
      );
      const selectOption = await service.createOption(
        {
          propertyId: selectProperty.id,
          expectedPropertyRevision: selectProperty.revision,
          name: 'Open',
        },
        owner,
      );
      const record = await service.createRecord({ collectionId: collection.id }, owner);

      // The cell edit holds the select property FOR UPDATE and pauses
      // before the value insert whose foreign key takes FOR KEY SHARE on
      // the option row. The rename holds the option FOR UPDATE and waits
      // for the property. Locking the property before the option keeps
      // the two orders compatible.
      const { reachedPromise, release } = gateRepoBefore(
        (service as any).collections,
        'insertValue',
        (_data: any, trx: any) => trx !== undefined,
      );

      const valuePromise = service.setValue(
        {
          collectionId: collection.id,
          recordPageId: record.page.id,
          propertyId: selectOption.propertyId,
          expectedRevision: 0,
          value: selectOption.id,
        },
        owner,
      );
      await reachedPromise;

      const renamePromise = serviceB.updateOption({
        optionId: selectOption.id,
        expectedRevision: selectOption.revision,
        name: 'Opened',
      } as any, owner);
      const writerPid = await findIdleTxnPid(db, '%collection%');
      await assertBlockedBy(
        db,
        writerPid,
        '%collection_properties%for update%',
      );

      release();
      const [valueResult, renameResult] = await Promise.allSettled([
        valuePromise,
        renamePromise,
      ]);
      expect(valueResult.status).toBe('fulfilled');
      expect(renameResult.status).toBe('fulfilled');
    });

    it('rejects a view save after the collection is archived during the request', async () => {
      const { collection, view } = await makeCollection(
        serviceB,
        'Archive during view save',
      );
      // Pause after the pre-transaction context read (collection still
      // active) but before the transaction takes the collections lock.
      // The archive commits in that window; the in-transaction re-check
      // of archivedAt must reject the save.
      const { reachedPromise, release } = gateRepo(
        serviceB as any,
        'loadContext',
        () => true,
      );

      const viewPromise = serviceB.updateView({
        viewId: view.id,
        expectedRevision: view.revision,
        name: 'Table',
        definition: viewDefinition(view, {}),
      } as any, owner);
      await reachedPromise;

      await service.archiveCollection(
        {
          collectionId: collection.id,
          expectedSchemaRevision: collection.schemaRevision + 1,
        },
        owner,
        workspace,
      );

      release();
      await expect(viewPromise).rejects.toThrow('Collection not found');
    });

    it('accepts view saves without expectedSchemaRevision from pre-deploy clients', async () => {
      const { collection, view } = await makeCollection(
        service,
        'Legacy client save',
      );
      const updated = await service.updateView(
        {
          viewId: view.id,
          expectedRevision: view.revision,
          name: 'Renamed',
          definition: viewDefinition(view, {}),
        } as any,
        owner,
      );
      expect(Number(updated.revision)).toBe(view.revision + 1);
      const rows = await service.query({ collectionId: collection.id }, owner);
      expect(rows.viewId).toBe(view.id);
    });

    it('rejects view saves with a stale expectedSchemaRevision when supplied', async () => {
      const { view } = await makeCollection(service, 'Schema CAS');
      await expect(
        service.updateView({
          viewId: view.id,
          expectedRevision: view.revision,
          expectedSchemaRevision: 999,
          name: 'Table',
          definition: viewDefinition(view, {}),
        } as any, owner),
      ).rejects.toMatchObject({
        response: { code: 'COLLECTION_SCHEMA_CONFLICT' },
      });
    });
  });
});
