import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectKysely } from 'nestjs-kysely';
import { createHmac, timingSafeEqual } from 'node:crypto';
import Decimal from 'decimal.js';
import { generateJitteredKeyBetween } from 'fractional-indexing-jittered';
import { sql } from 'kysely';
import type { JsonValue } from '@wrenlore/db/types/db';
import type {
  CollectionProperty,
  CollectionValue,
  CollectionView,
  Page,
  User,
  Workspace,
} from '@wrenlore/db/types/entity.types';
import type {
  KyselyDB,
  KyselyTransaction,
} from '@wrenlore/db/types/kysely.types';
import { executeTx } from '@wrenlore/db/utils';
import { CollectionRepo } from '@wrenlore/db/repos/collection/collection.repo';
import { PageRepo } from '@wrenlore/db/repos/page/page.repo';
import { PageHistoryRepo } from '@wrenlore/db/repos/page/page-history.repo';
import { PagePermissionRepo } from '@wrenlore/db/repos/page/page-permission.repo';
import { PageService } from '../page/services/page.service';
import { PageAccessService } from '../page/page-access/page-access.service';
import SpaceAbilityFactory from '../casl/abilities/space-ability.factory';
import {
  SpaceCaslAction,
  SpaceCaslSubject,
} from '../casl/interfaces/space-ability.type';
import {
  AUDIT_SERVICE,
  IAuditService,
} from '../../integrations/audit/audit.service';
import { AuditEvent, AuditResource } from '../../common/events/audit-events';
import { WsService } from '../../ws/ws.service';
import { jsonToNode } from '../../collaboration/collaboration.util';
import { EnvironmentService } from '../../integrations/environment/environment.service';
import {
  ArchiveCollectionDto,
  ArchiveOptionDto,
  ArchivePropertyDto,
  ArchiveRecordDto,
  CollectionEventsDto,
  CreateCollectionDto,
  CreateOptionDto,
  CreatePropertyDto,
  CreateRecordDto,
  QueryCollectionDto,
  RestoreCollectionDto,
  RestoreRecordDto,
  SetCollectionValueDto,
  SetRecordTitleDto,
  UpdateCollectionViewDto,
  UpdateOptionDto,
  UpdatePropertyDto,
  CollectionCsvPreviewDto,
  CollectionImportCommitDto,
  CollectionCanonicalPreviewDto,
} from './dto/collection.dto';
import {
  collectionFilterSchema,
  collectionPropertyTypes,
  collectionSortSchema,
  CollectionCellState,
  CollectionPropertyType,
  CollectionQueryResult,
  CollectionResultRow,
  CollectionSummaryFunction,
  CollectionSummaryResult,
  CollectionViewDefinitionV1,
  FieldReference,
  fieldReferenceKey,
  parseCollectionViewDefinition,
} from './collection.types';

type CollectionContext = {
  collection: Awaited<ReturnType<CollectionRepo['findById']>> & {};
  page: Page;
  canEdit: boolean;
};

type InternalRow = CollectionResultRow & { position: string };

const ExactDecimal = Decimal.clone({ precision: 80 });
const MAX_QUERY_RECORDS = 25_000;
const MAX_QUERY_VALUES = 1_000_000;

type SortComponent = { nullBucket: 0 | 1; value: string | null };

type CollectionCursor = {
  collectionId: string;
  schemaRevision: number;
  viewId: string;
  viewRevision: number;
  sortKey: string;
  tuple: SortComponent[];
  pageId: string;
};

type ImportIssue = {
  row?: number;
  column?: string;
  severity: 'warning' | 'error';
  message: string;
};

type CsvImportRow = {
  title: string;
  values: Record<string, string>;
};

export type CollectionMutationExecution = {
  trx?: KyselyTransaction;
  actorType?: 'user' | 'agent';
  agentName?: string;
  requestKey?: string;
};

@Injectable()
export class CollectionService {
  constructor(
    @InjectKysely() private readonly db: KyselyDB,
    private readonly collections: CollectionRepo,
    private readonly pages: PageRepo,
    private readonly pageHistory: PageHistoryRepo,
    private readonly pagePermissions: PagePermissionRepo,
    private readonly pageService: PageService,
    private readonly pageAccess: PageAccessService,
    private readonly spaceAbility: SpaceAbilityFactory,
    private readonly ws: WsService,
    private readonly environment: EnvironmentService,
    @Inject(AUDIT_SERVICE) private readonly audit: IAuditService,
  ) {}

  async createCollection(
    dto: CreateCollectionDto,
    user: User,
    workspace: Workspace,
  ) {
    await this.validateCreatePermission(dto, user);

    const result = await executeTx(this.db, async (trx) => {
      const page = await this.pageService.create(
        user.id,
        workspace.id,
        {
          title: dto.title,
          spaceId: dto.spaceId,
          parentPageId: dto.parentPageId,
          ...(dto.description
            ? { content: dto.description, format: 'markdown' as const }
            : {}),
        },
        trx,
        'collection',
      );

      const collection = await this.collections.insertCollection(
        {
          pageId: page.id,
          workspaceId: workspace.id,
          spaceId: dto.spaceId,
          createdById: user.id,
        },
        trx,
      );

      const view = await this.collections.insertView(
        {
          collectionId: collection.id,
          name: 'Table',
          layout: 'table',
          definitionVersion: 1,
          position: generateJitteredKeyBetween(null, null),
          visibleColumns: [{ kind: 'title' }] as JsonValue,
          columnConfig: {} as JsonValue,
          layoutConfig: {
            pageSize: 50,
            summaries: [],
            extensions: {},
          } as JsonValue,
          filterAst: [] as JsonValue,
          sortAst: [] as JsonValue,
          createdById: user.id,
          updatedById: user.id,
        },
        trx,
      );

      await this.collections.appendEvent(
        {
          collectionId: collection.id,
          actorId: user.id,
          actorType: 'user',
          operation: 'collection.created',
          committedRevision: 1,
          afterValue: {
            pageId: page.id,
            title: dto.title,
            viewId: view.id,
          },
        },
        trx,
      );

      return { collection, page, view };
    });

    this.pageService.notifyCreated(result.page);
    await this.audit.log({
      event: AuditEvent.COLLECTION_CREATED,
      resourceType: AuditResource.COLLECTION,
      resourceId: result.collection.id,
      spaceId: result.collection.spaceId,
      changes: {
        after: { pageId: result.page.id, title: dto.title },
      },
    });

    return this.getCollection(result.collection.id, user);
  }

  async getCollection(collectionId: string, user: User) {
    const context = await this.loadContext(collectionId, user, false);
    const [properties, views, people] = await Promise.all([
      this.collections.listProperties(collectionId),
      this.collections.listViews(collectionId),
      this.db
        .selectFrom('users')
        .select(['id', 'name', 'email', 'avatarUrl'])
        .where('workspaceId', '=', context.collection.workspaceId)
        .where('deletedAt', 'is', null)
        .where('deactivatedAt', 'is', null)
        .orderBy('name', 'asc')
        .orderBy('email', 'asc')
        .execute(),
    ]);
    const options = await this.collections.listOptions(
      properties.map((property) => property.id),
      true,
    );
    const optionsByProperty = new Map<string, typeof options>();
    for (const option of options) {
      const list = optionsByProperty.get(option.propertyId) ?? [];
      list.push(option);
      optionsByProperty.set(option.propertyId, list);
    }

    return {
      ...context.collection,
      schemaRevision: Number(context.collection.schemaRevision),
      page: context.page,
      permissions: { canEdit: context.canEdit },
      people,
      properties: properties.map((property) => ({
        ...property,
        revision: Number(property.revision),
        options: (optionsByProperty.get(property.id) ?? []).map((option) => ({
          ...option,
          revision: Number(option.revision),
        })),
      })),
      views: views.map((view) => ({
        ...view,
        revision: Number(view.revision),
        definition: this.definitionFromView(view),
      })),
    };
  }

  async getCollectionByPage(pageId: string, user: User) {
    const collection = await this.collections.findByPageId(pageId);
    if (!collection) throw new NotFoundException('Collection not found');
    return this.getCollection(collection.id, user);
  }

  async getRecordInfo(pageId: string, user: User) {
    const [record, page] = await Promise.all([
      this.collections.findRecordByPageId(pageId),
      this.pages.findById(pageId),
    ]);
    if (
      !record ||
      !page ||
      page.deletedAt ||
      page.kind !== 'collection_record'
    ) {
      throw new NotFoundException('Collection record not found');
    }
    const permissions = await this.pageAccess.validateCanViewWithPermissions(
      page,
      user,
    );
    const [collection, values] = await Promise.all([
      this.getCollection(record.collectionId, user),
      this.collections.listValuesForRecord(pageId),
    ]);
    return {
      collection,
      record: {
        pageId,
        slugId: page.slugId,
        title: page.title ?? '',
        titleRevision: Number(record.titleRevision),
        canEdit: permissions.canEdit,
        values: Object.fromEntries(
          values.map((value) => [value.propertyId, this.cellFromRow(value)]),
        ),
      },
    };
  }

  async archiveCollection(
    dto: ArchiveCollectionDto,
    user: User,
    workspace: Workspace,
  ) {
    const context = await this.loadContext(dto.collectionId, user, true);
    const now = new Date();
    await executeTx(this.db, async (trx) => {
      const current = await this.collections.findById(
        dto.collectionId,
        trx,
        true,
      );
      if (!current || current.archivedAt) {
        throw new NotFoundException('Collection not found');
      }
      if (Number(current.schemaRevision) !== dto.expectedSchemaRevision) {
        throw this.schemaConflict(current, dto.expectedSchemaRevision);
      }

      await trx
        .updateTable('collections')
        .set({ archivedAt: now, updatedAt: now })
        .where('id', '=', current.id)
        .execute();
      await sql`
        with recursive descendants as (
          select id
          from pages
          where id = ${current.pageId}
          union all
          select child.id
          from pages child
          inner join descendants parent on child.parent_page_id = parent.id
        )
        update pages
        set
          deleted_at = ${now},
          deleted_by_id = ${user.id},
          updated_at = ${now}
        where id in (select id from descendants)
          and deleted_at is null
      `.execute(trx);
      await this.collections.appendEvent(
        {
          collectionId: current.id,
          actorId: user.id,
          actorType: 'user',
          operation: 'collection.archived',
          baseRevision: current.schemaRevision,
          committedRevision: current.schemaRevision,
          beforeValue: { archivedAt: null },
          afterValue: { archivedAt: now.toISOString() },
        },
        trx,
      );
    });

    await this.audit.logWithContext(
      {
        event: AuditEvent.COLLECTION_ARCHIVED,
        resourceType: AuditResource.COLLECTION,
        resourceId: dto.collectionId,
        spaceId: context.collection.spaceId,
      },
      { workspaceId: workspace.id, actorId: user.id },
    );
    await this.emitInvalidation(context, 'collection.archived');
    return { archived: true };
  }

  async restoreCollection(
    dto: RestoreCollectionDto,
    user: User,
    workspace: Workspace,
  ) {
    const collection = await this.collections.findById(dto.collectionId);
    if (!collection || !collection.archivedAt) {
      throw new NotFoundException('Archived Collection not found');
    }
    const page = await this.pages.findById(collection.pageId);
    if (!page || page.kind !== 'collection') {
      throw new NotFoundException('Collection page not found');
    }
    await this.pageAccess.validateCanEdit(page, user);
    if (Number(collection.schemaRevision) !== dto.expectedSchemaRevision) {
      throw this.schemaConflict(collection, dto.expectedSchemaRevision);
    }

    await executeTx(this.db, async (trx) => {
      const current = await this.collections.findById(
        dto.collectionId,
        trx,
        true,
      );
      if (!current || !current.archivedAt) {
        throw new NotFoundException('Archived Collection not found');
      }
      if (Number(current.schemaRevision) !== dto.expectedSchemaRevision) {
        throw this.schemaConflict(current, dto.expectedSchemaRevision);
      }
      await trx
        .updateTable('collections')
        .set({ archivedAt: null, updatedAt: new Date() })
        .where('id', '=', current.id)
        .execute();
      const restoredAt = new Date();
      await sql`
        with recursive descendants as (
          select id
          from pages
          where id = ${current.pageId}
          union all
          select child.id
          from pages child
          inner join descendants parent on child.parent_page_id = parent.id
        )
        update pages
        set
          deleted_at = null,
          deleted_by_id = null,
          updated_at = ${restoredAt}
        where id in (select id from descendants)
          and deleted_at = ${current.archivedAt}
      `.execute(trx);
      await this.collections.appendEvent(
        {
          collectionId: current.id,
          actorId: user.id,
          actorType: 'user',
          operation: 'collection.restored',
          baseRevision: current.schemaRevision,
          committedRevision: current.schemaRevision,
          beforeValue: { archivedAt: current.archivedAt.toISOString() },
          afterValue: { archivedAt: null },
        },
        trx,
      );
    });

    await this.audit.logWithContext(
      {
        event: AuditEvent.COLLECTION_RESTORED,
        resourceType: AuditResource.COLLECTION,
        resourceId: collection.id,
        spaceId: collection.spaceId,
        metadata: { operation: 'restored' },
      },
      { workspaceId: workspace.id, actorId: user.id },
    );
    await this.emitInvalidation(
      { collection, page, canEdit: true },
      'collection.restored',
    );
    return this.getCollection(collection.id, user);
  }

  async createRecord(
    dto: CreateRecordDto,
    user: User,
    execution: CollectionMutationExecution = {},
  ) {
    const context = await this.loadContext(dto.collectionId, user, true);
    const mutate = async (trx: KyselyTransaction) => {
      const collection = await this.collections.findById(
        dto.collectionId,
        trx,
        true,
      );
      if (!collection || collection.archivedAt) {
        throw new NotFoundException('Collection not found');
      }
      if (
        dto.expectedSchemaRevision !== undefined &&
        Number(collection.schemaRevision) !== dto.expectedSchemaRevision
      ) {
        throw this.schemaConflict(collection, dto.expectedSchemaRevision);
      }

      const page = await this.pageService.create(
        user.id,
        collection.workspaceId,
        {
          title: dto.title ?? '',
          spaceId: collection.spaceId,
          parentPageId: collection.pageId,
        },
        trx,
        'collection_record',
      );

      const last = await trx
        .selectFrom('collectionRecords')
        .select('position')
        .where('collectionId', '=', collection.id)
        .orderBy('position', 'desc')
        .limit(1)
        .executeTakeFirst();
      const record = await this.collections.insertRecord(
        {
          collectionId: collection.id,
          pageId: page.id,
          position: generateJitteredKeyBetween(last?.position ?? null, null),
          createdById: user.id,
        },
        trx,
      );

      if (dto.initialValues) {
        for (const [propertyId, value] of Object.entries(dto.initialValues)) {
          if (value === null) continue;
          await this.writeValueInTransaction(
            {
              collectionId: collection.id,
              recordPageId: page.id,
              propertyId,
              expectedRevision: 0,
              value,
              clear: false,
            },
            user,
            trx,
            execution,
          );
        }
      }

      await this.collections.appendEvent(
        {
          collectionId: collection.id,
          recordPageId: page.id,
          actorId: user.id,
          actorType: execution.actorType ?? 'user',
          agentName: execution.agentName,
          requestKey: execution.requestKey,
          operation: 'record.created',
          committedRevision: 0,
          afterValue: { pageId: page.id, title: page.title ?? '' },
        },
        trx,
      );
      return { page, record };
    };
    const result = execution.trx
      ? await mutate(execution.trx)
      : await executeTx(this.db, mutate);

    if (!execution.trx) {
      this.pageService.notifyCreated(result.page);
      await this.audit.log({
        event: AuditEvent.COLLECTION_RECORD_CREATED,
        resourceType: AuditResource.COLLECTION,
        resourceId: dto.collectionId,
        spaceId: context.collection.spaceId,
        metadata: { recordPageId: result.page.id },
      });
      await this.emitInvalidation(context, 'record.created', result.page.id);
    }
    return {
      page: result.page,
      titleRevision: Number(result.record.titleRevision),
    };
  }

  async archiveRecord(dto: ArchiveRecordDto, user: User) {
    const context = await this.loadContext(dto.collectionId, user, true);
    const page = await this.pages.findById(dto.recordPageId);
    if (!page) throw new NotFoundException('Record page not found');
    await this.pageAccess.validateCanEdit(page, user);
    const now = new Date();

    await executeTx(this.db, async (trx) => {
      const record = await this.collections.findRecord(
        dto.collectionId,
        dto.recordPageId,
        trx,
        true,
      );
      if (!record) throw new NotFoundException('Record not found');
      const currentPage = await this.pages.findById(dto.recordPageId, {
        trx,
        withLock: true,
      });
      if (
        !currentPage ||
        currentPage.deletedAt ||
        currentPage.kind !== 'collection_record'
      ) {
        throw new NotFoundException('Active record page not found');
      }
      const values = await trx
        .selectFrom('collectionValues')
        .selectAll()
        .where('recordPageId', '=', dto.recordPageId)
        .execute();
      await this.collections.appendEvent(
        {
          collectionId: dto.collectionId,
          recordPageId: dto.recordPageId,
          actorId: user.id,
          actorType: 'user',
          operation: 'record.archived',
          beforeValue: {
            title: currentPage.title ?? '',
            titleRevision: Number(record.titleRevision),
            values: values.map((value) => this.cellFromRow(value)),
          } as JsonValue,
          afterValue: { archivedAt: now.toISOString() },
        },
        trx,
      );
      await trx
        .updateTable('pages')
        .set({ deletedAt: now, deletedById: user.id, updatedAt: now })
        .where('id', '=', dto.recordPageId)
        .execute();
    });

    await this.audit.log({
      event: AuditEvent.COLLECTION_RECORD_ARCHIVED,
      resourceType: AuditResource.COLLECTION,
      resourceId: dto.collectionId,
      spaceId: context.collection.spaceId,
      metadata: { recordPageId: dto.recordPageId },
    });
    await this.emitInvalidation(context, 'record.archived', dto.recordPageId);
    return { archived: true };
  }

  async restoreRecord(dto: RestoreRecordDto, user: User) {
    const context = await this.loadContext(dto.collectionId, user, true);
    const page = await this.pages.findById(dto.recordPageId);
    if (!page || !page.deletedAt || page.kind !== 'collection_record') {
      throw new NotFoundException('Archived record not found');
    }
    await this.pageAccess.validateCanEdit(page, user);

    await executeTx(this.db, async (trx) => {
      const record = await this.collections.findRecord(
        dto.collectionId,
        dto.recordPageId,
        trx,
        true,
      );
      if (!record) throw new NotFoundException('Record membership not found');
      const currentPage = await this.pages.findById(dto.recordPageId, {
        trx,
        withLock: true,
      });
      if (
        !currentPage ||
        !currentPage.deletedAt ||
        currentPage.kind !== 'collection_record'
      ) {
        throw new NotFoundException('Archived record not found');
      }
      await trx
        .updateTable('pages')
        .set({ deletedAt: null, deletedById: null, updatedAt: new Date() })
        .where('id', '=', dto.recordPageId)
        .execute();
      await this.collections.appendEvent(
        {
          collectionId: dto.collectionId,
          recordPageId: dto.recordPageId,
          actorId: user.id,
          actorType: 'user',
          operation: 'record.restored',
          beforeValue: { archivedAt: currentPage.deletedAt.toISOString() },
          afterValue: { archivedAt: null },
        },
        trx,
      );
    });
    await this.audit.log({
      event: AuditEvent.COLLECTION_RECORD_RESTORED,
      resourceType: AuditResource.COLLECTION,
      resourceId: dto.collectionId,
      spaceId: context.collection.spaceId,
      metadata: { recordPageId: dto.recordPageId },
    });
    await this.emitInvalidation(context, 'record.restored', dto.recordPageId);
    return { restored: true };
  }

  async createProperty(dto: CreatePropertyDto, user: User) {
    const context = await this.loadContext(dto.collectionId, user, true);
    this.validatePropertyConfig(dto.type, dto.config ?? {});

    const result = await executeTx(this.db, async (trx) => {
      const collection = await this.collections.findById(
        dto.collectionId,
        trx,
        true,
      );
      if (!collection || collection.archivedAt) {
        throw new NotFoundException('Collection not found');
      }
      if (Number(collection.schemaRevision) !== dto.expectedSchemaRevision) {
        throw this.schemaConflict(collection, dto.expectedSchemaRevision);
      }
      const last = await trx
        .selectFrom('collectionProperties')
        .select('position')
        .where('collectionId', '=', collection.id)
        .where('archivedAt', 'is', null)
        .orderBy('position', 'desc')
        .limit(1)
        .executeTakeFirst();
      const property = await this.collections.insertProperty(
        {
          collectionId: collection.id,
          name: dto.name.trim(),
          type: dto.type,
          position:
            dto.position ??
            generateJitteredKeyBetween(last?.position ?? null, null),
          config: dto.config as JsonValue,
          createdById: user.id,
          updatedById: user.id,
        },
        trx,
      );
      const updatedCollection = await trx
        .updateTable('collections')
        .set({
          schemaRevision: sql`schema_revision + 1`,
          updatedAt: new Date(),
        })
        .where('id', '=', collection.id)
        .returning('schemaRevision')
        .executeTakeFirstOrThrow();

      let viewRevision: number | undefined;
      if (dto.viewId) {
        if (dto.expectedViewRevision === undefined) {
          throw new BadRequestException(
            'expectedViewRevision is required when viewId is supplied',
          );
        }
        const view = await this.collections.findView(dto.viewId, trx, true);
        if (!view || view.archivedAt || view.collectionId !== collection.id) {
          throw new NotFoundException('Collection view not found');
        }
        if (Number(view.revision) !== dto.expectedViewRevision) {
          throw this.revisionConflict('COLLECTION_VIEW_CONFLICT', view, dto);
        }
        const definition = this.definitionFromView(view);
        if (definition.visibleColumns.length >= 100) {
          throw new BadRequestException(
            'A Table view can show at most 100 columns',
          );
        }
        const field = { kind: 'property' as const, propertyId: property.id };
        const nextDefinition: CollectionViewDefinitionV1 = {
          ...definition,
          visibleColumns: [...definition.visibleColumns, field],
          columnConfig: {
            ...definition.columnConfig,
            [`property:${property.id}`]: { width: 190 },
          },
        };
        const nextView = await trx
          .updateTable('collectionViews')
          .set({
            visibleColumns: nextDefinition.visibleColumns as JsonValue,
            columnConfig: nextDefinition.columnConfig as JsonValue,
            revision: sql`revision + 1`,
            updatedById: user.id,
            updatedAt: new Date(),
          })
          .where('id', '=', view.id)
          .where('revision', '=', view.revision)
          .returningAll()
          .executeTakeFirst();
        if (!nextView) {
          throw this.revisionConflict('COLLECTION_VIEW_CONFLICT', view, dto);
        }
        viewRevision = Number(nextView.revision);
        await this.collections.appendEvent(
          {
            collectionId: collection.id,
            viewId: view.id,
            actorId: user.id,
            actorType: 'user',
            operation: 'view.updated',
            baseRevision: view.revision,
            committedRevision: nextView.revision,
            beforeValue: {
              name: view.name,
              definition,
            } as JsonValue,
            afterValue: {
              name: nextView.name,
              definition: nextDefinition,
            } as JsonValue,
          },
          trx,
        );
      }
      await this.collections.appendEvent(
        {
          collectionId: collection.id,
          propertyId: property.id,
          actorId: user.id,
          actorType: 'user',
          operation: 'property.created',
          baseRevision: collection.schemaRevision,
          committedRevision: updatedCollection.schemaRevision,
          afterValue: {
            id: property.id,
            name: property.name,
            type: property.type,
          },
        },
        trx,
      );
      return {
        property,
        schemaRevision: updatedCollection.schemaRevision,
        viewRevision,
      };
    });

    await this.audit.log({
      event: AuditEvent.COLLECTION_PROPERTY_CREATED,
      resourceType: AuditResource.COLLECTION,
      resourceId: dto.collectionId,
      spaceId: context.collection.spaceId,
      metadata: { propertyId: result.property.id, type: result.property.type },
    });
    await this.refreshCollectionSearchText(context.collection.id);
    await this.emitInvalidation(context, 'schema.changed');
    return {
      ...result.property,
      revision: Number(result.property.revision),
      schemaRevision: Number(result.schemaRevision),
      ...(result.viewRevision !== undefined
        ? { viewRevision: result.viewRevision }
        : {}),
    };
  }

  async updateProperty(dto: UpdatePropertyDto, user: User) {
    const property = await this.collections.findProperty(dto.propertyId);
    if (!property || property.archivedAt) {
      throw new NotFoundException('Property not found');
    }
    const context = await this.loadContext(property.collectionId, user, true);
    if (dto.config) {
      this.validatePropertyConfig(
        property.type as CollectionPropertyType,
        dto.config,
      );
    }

    const result = await executeTx(this.db, async (trx) => {
      const collection = await this.collections.findById(
        property.collectionId,
        trx,
        true,
      );
      if (!collection || collection.archivedAt) {
        throw new NotFoundException('Collection not found');
      }
      const current = await this.collections.findProperty(
        dto.propertyId,
        trx,
        true,
      );
      if (!current || current.archivedAt) {
        throw new NotFoundException('Property not found');
      }
      if (Number(current.revision) !== dto.expectedRevision) {
        throw this.revisionConflict(
          'COLLECTION_PROPERTY_CONFLICT',
          current,
          dto,
        );
      }
      const updated = await trx
        .updateTable('collectionProperties')
        .set({
          ...(dto.name !== undefined ? { name: dto.name.trim() } : {}),
          ...(dto.config !== undefined
            ? { config: dto.config as JsonValue }
            : {}),
          ...(dto.position !== undefined ? { position: dto.position } : {}),
          revision: sql`revision + 1`,
          updatedById: user.id,
          updatedAt: new Date(),
        })
        .where('id', '=', current.id)
        .where('revision', '=', current.revision)
        .returningAll()
        .executeTakeFirstOrThrow();
      const next = await trx
        .updateTable('collections')
        .set({
          schemaRevision: sql`schema_revision + 1`,
          updatedAt: new Date(),
        })
        .where('id', '=', collection.id)
        .returning('schemaRevision')
        .executeTakeFirstOrThrow();
      await this.collections.appendEvent(
        {
          collectionId: collection.id,
          propertyId: current.id,
          actorId: user.id,
          actorType: 'user',
          operation: 'property.updated',
          baseRevision: current.revision,
          committedRevision: updated.revision,
          beforeValue: this.propertySnapshot(current),
          afterValue: this.propertySnapshot(updated),
        },
        trx,
      );
      return { updated, schemaRevision: next.schemaRevision };
    });

    await this.audit.log({
      event: AuditEvent.COLLECTION_PROPERTY_UPDATED,
      resourceType: AuditResource.COLLECTION,
      resourceId: property.collectionId,
      spaceId: context.collection.spaceId,
      metadata: { propertyId: property.id },
    });
    await this.refreshCollectionSearchText(context.collection.id);
    await this.emitInvalidation(context, 'schema.changed');
    return {
      ...result.updated,
      revision: Number(result.updated.revision),
      schemaRevision: Number(result.schemaRevision),
    };
  }

  async archiveProperty(dto: ArchivePropertyDto, user: User) {
    const property = await this.collections.findProperty(dto.propertyId);
    if (!property || property.archivedAt) {
      throw new NotFoundException('Property not found');
    }
    const context = await this.loadContext(property.collectionId, user, true);

    const now = new Date();
    const result = await executeTx(this.db, async (trx) => {
      const collection = await this.collections.findById(
        property.collectionId,
        trx,
        true,
      );
      if (!collection || collection.archivedAt) {
        throw new NotFoundException('Collection not found');
      }
      const current = await this.collections.findProperty(
        property.id,
        trx,
        true,
      );
      if (!current || current.archivedAt) {
        throw new NotFoundException('Property not found');
      }
      if (Number(current.revision) !== dto.expectedRevision) {
        throw this.revisionConflict(
          'COLLECTION_PROPERTY_CONFLICT',
          current,
          dto,
        );
      }
      const views = await this.collections.listViews(collection.id, false, trx);
      const dependentViews: Array<{
        id: string;
        name: string;
        revision: number;
      }> = [];
      const references: Array<{ viewId: string; kind: string }> = [];
      for (const view of views) {
        const kinds = this.viewPropertyReferenceKinds(view, current.id);
        if (kinds.length > 0) {
          dependentViews.push({
            id: view.id,
            name: view.name,
            revision: Number(view.revision),
          });
          for (const kind of kinds) {
            references.push({ viewId: view.id, kind });
          }
        }
      }
      if (dependentViews.length > 0) {
        throw new BadRequestException({
          code: 'COLLECTION_PROPERTY_IN_USE',
          propertyId: current.id,
          dependentViews,
          references,
        });
      }
      const updated = await trx
        .updateTable('collectionProperties')
        .set({
          archivedAt: now,
          revision: sql`revision + 1`,
          updatedById: user.id,
          updatedAt: now,
        })
        .where('id', '=', current.id)
        .returningAll()
        .executeTakeFirstOrThrow();
      const next = await trx
        .updateTable('collections')
        .set({ schemaRevision: sql`schema_revision + 1`, updatedAt: now })
        .where('id', '=', current.collectionId)
        .returning('schemaRevision')
        .executeTakeFirstOrThrow();
      await this.collections.appendEvent(
        {
          collectionId: current.collectionId,
          propertyId: current.id,
          actorId: user.id,
          actorType: 'user',
          operation: 'property.archived',
          baseRevision: current.revision,
          committedRevision: updated.revision,
          beforeValue: this.propertySnapshot(current),
          afterValue: { archivedAt: now.toISOString() },
        },
        trx,
      );
      return { updated, schemaRevision: next.schemaRevision };
    });

    await this.audit.log({
      event: AuditEvent.COLLECTION_PROPERTY_ARCHIVED,
      resourceType: AuditResource.COLLECTION,
      resourceId: property.collectionId,
      spaceId: context.collection.spaceId,
      metadata: { propertyId: property.id },
    });
    await this.refreshCollectionSearchText(context.collection.id);
    await this.emitInvalidation(context, 'schema.changed');
    return {
      ...result.updated,
      revision: Number(result.updated.revision),
      schemaRevision: Number(result.schemaRevision),
    };
  }

  async createOption(dto: CreateOptionDto, user: User) {
    const property = await this.collections.findProperty(dto.propertyId);
    if (!property || property.archivedAt) {
      throw new NotFoundException('Property not found');
    }
    if (property.type !== 'select' && property.type !== 'status') {
      throw new BadRequestException(
        'Only Select and Status properties have options',
      );
    }
    if (property.type === 'status' && !dto.statusGroup) {
      throw new BadRequestException('Status options require a semantic group');
    }
    if (property.type === 'select' && dto.statusGroup) {
      throw new BadRequestException(
        'Select options cannot have a status group',
      );
    }
    const context = await this.loadContext(property.collectionId, user, true);
    const result = await executeTx(this.db, async (trx) => {
      const lockedCollection = await this.collections.findById(
        property.collectionId,
        trx,
        true,
      );
      if (!lockedCollection || lockedCollection.archivedAt) {
        throw new NotFoundException('Collection not found');
      }
      const current = await this.collections.findProperty(
        property.id,
        trx,
        true,
      );
      if (!current || current.archivedAt) {
        throw new NotFoundException('Property not found');
      }
      if (Number(current.revision) !== dto.expectedPropertyRevision) {
        throw this.revisionConflict(
          'COLLECTION_PROPERTY_CONFLICT',
          current,
          dto,
        );
      }
      const last = await trx
        .selectFrom('collectionPropertyOptions')
        .select('position')
        .where('propertyId', '=', current.id)
        .where('archivedAt', 'is', null)
        .orderBy('position', 'desc')
        .limit(1)
        .executeTakeFirst();
      const option = await this.collections.insertOption(
        {
          propertyId: current.id,
          name: dto.name.trim(),
          color: dto.color ?? 'gray',
          position:
            dto.position ??
            generateJitteredKeyBetween(last?.position ?? null, null),
          statusGroup: dto.statusGroup ?? null,
        },
        trx,
      );
      const updatedProperty = await trx
        .updateTable('collectionProperties')
        .set({
          revision: sql`revision + 1`,
          updatedById: user.id,
          updatedAt: new Date(),
        })
        .where('id', '=', current.id)
        .returning('revision')
        .executeTakeFirstOrThrow();
      const updatedCollection = await trx
        .updateTable('collections')
        .set({
          schemaRevision: sql`schema_revision + 1`,
          updatedAt: new Date(),
        })
        .where('id', '=', current.collectionId)
        .returning('schemaRevision')
        .executeTakeFirstOrThrow();
      await this.collections.appendEvent(
        {
          collectionId: current.collectionId,
          propertyId: current.id,
          actorId: user.id,
          actorType: 'user',
          operation: 'option.created',
          baseRevision: current.revision,
          committedRevision: updatedProperty.revision,
          afterValue: {
            id: option.id,
            name: option.name,
            statusGroup: option.statusGroup,
          },
        },
        trx,
      );
      return {
        option,
        propertyRevision: updatedProperty.revision,
        schemaRevision: updatedCollection.schemaRevision,
      };
    });

    await this.refreshCollectionSearchText(context.collection.id);
    await this.emitInvalidation(context, 'schema.changed');
    return {
      ...result.option,
      revision: Number(result.option.revision),
      propertyRevision: Number(result.propertyRevision),
      schemaRevision: Number(result.schemaRevision),
    };
  }

  async updateOption(dto: UpdateOptionDto, user: User) {
    const option = await this.collections.findOption(dto.optionId);
    if (!option || option.archivedAt)
      throw new NotFoundException('Option not found');
    const property = await this.collections.findProperty(option.propertyId);
    if (!property || property.archivedAt)
      throw new NotFoundException('Property not found');
    const context = await this.loadContext(property.collectionId, user, true);
    if (property.type === 'status' && dto.statusGroup === null) {
      throw new BadRequestException('Status options require a semantic group');
    }
    if (property.type === 'select' && dto.statusGroup) {
      throw new BadRequestException(
        'Select options cannot have a status group',
      );
    }

    const result = await executeTx(this.db, async (trx) => {
      const lockedCollection = await this.collections.findById(
        property.collectionId,
        trx,
        true,
      );
      if (!lockedCollection || lockedCollection.archivedAt) {
        throw new NotFoundException('Collection not found');
      }
      const lockedProperty = await this.collections.findProperty(
        property.id,
        trx,
        true,
      );
      if (!lockedProperty || lockedProperty.archivedAt) {
        throw new NotFoundException('Property not found');
      }
      const current = await this.collections.findOption(option.id, trx, true);
      if (!current || current.archivedAt)
        throw new NotFoundException('Option not found');
      if (Number(current.revision) !== dto.expectedRevision) {
        throw this.revisionConflict('COLLECTION_OPTION_CONFLICT', current, dto);
      }
      const updated = await trx
        .updateTable('collectionPropertyOptions')
        .set({
          ...(dto.name !== undefined ? { name: dto.name.trim() } : {}),
          ...(dto.color !== undefined ? { color: dto.color } : {}),
          ...(dto.position !== undefined ? { position: dto.position } : {}),
          ...(dto.statusGroup !== undefined
            ? { statusGroup: dto.statusGroup }
            : {}),
          revision: sql`revision + 1`,
          updatedAt: new Date(),
        })
        .where('id', '=', current.id)
        .returningAll()
        .executeTakeFirstOrThrow();
      const updatedProperty = await trx
        .updateTable('collectionProperties')
        .set({
          revision: sql`revision + 1`,
          updatedById: user.id,
          updatedAt: new Date(),
        })
        .where('id', '=', property.id)
        .returning('revision')
        .executeTakeFirstOrThrow();
      const updatedCollection = await trx
        .updateTable('collections')
        .set({
          schemaRevision: sql`schema_revision + 1`,
          updatedAt: new Date(),
        })
        .where('id', '=', property.collectionId)
        .returning('schemaRevision')
        .executeTakeFirstOrThrow();
      await this.collections.appendEvent(
        {
          collectionId: property.collectionId,
          propertyId: property.id,
          actorId: user.id,
          actorType: 'user',
          operation: 'option.updated',
          baseRevision: current.revision,
          committedRevision: updated.revision,
          beforeValue: this.optionSnapshot(current),
          afterValue: this.optionSnapshot(updated),
        },
        trx,
      );
      return {
        updated,
        propertyRevision: updatedProperty.revision,
        schemaRevision: updatedCollection.schemaRevision,
      };
    });
    await this.refreshCollectionSearchText(context.collection.id);
    await this.emitInvalidation(context, 'schema.changed');
    return {
      ...result.updated,
      revision: Number(result.updated.revision),
      propertyRevision: Number(result.propertyRevision),
      schemaRevision: Number(result.schemaRevision),
    };
  }

  async archiveOption(dto: ArchiveOptionDto, user: User) {
    const option = await this.collections.findOption(dto.optionId);
    if (!option || option.archivedAt)
      throw new NotFoundException('Option not found');
    const property = await this.collections.findProperty(option.propertyId);
    if (!property || property.archivedAt)
      throw new NotFoundException('Property not found');
    const context = await this.loadContext(property.collectionId, user, true);
    const now = new Date();
    const result = await executeTx(this.db, async (trx) => {
      const lockedCollection = await this.collections.findById(
        property.collectionId,
        trx,
        true,
      );
      if (!lockedCollection || lockedCollection.archivedAt) {
        throw new NotFoundException('Collection not found');
      }
      const lockedProperty = await this.collections.findProperty(
        property.id,
        trx,
        true,
      );
      if (!lockedProperty || lockedProperty.archivedAt) {
        throw new NotFoundException('Property not found');
      }
      const current = await this.collections.findOption(option.id, trx, true);
      if (!current || current.archivedAt)
        throw new NotFoundException('Option not found');
      if (Number(current.revision) !== dto.expectedRevision) {
        throw this.revisionConflict('COLLECTION_OPTION_CONFLICT', current, dto);
      }
      const updated = await trx
        .updateTable('collectionPropertyOptions')
        .set({ archivedAt: now, revision: sql`revision + 1`, updatedAt: now })
        .where('id', '=', current.id)
        .returningAll()
        .executeTakeFirstOrThrow();
      const updatedProperty = await trx
        .updateTable('collectionProperties')
        .set({
          revision: sql`revision + 1`,
          updatedById: user.id,
          updatedAt: now,
        })
        .where('id', '=', property.id)
        .returning('revision')
        .executeTakeFirstOrThrow();
      const updatedCollection = await trx
        .updateTable('collections')
        .set({ schemaRevision: sql`schema_revision + 1`, updatedAt: now })
        .where('id', '=', property.collectionId)
        .returning('schemaRevision')
        .executeTakeFirstOrThrow();
      await this.collections.appendEvent(
        {
          collectionId: property.collectionId,
          propertyId: property.id,
          actorId: user.id,
          actorType: 'user',
          operation: 'option.archived',
          baseRevision: current.revision,
          committedRevision: updated.revision,
          beforeValue: this.optionSnapshot(current),
          afterValue: { archivedAt: now.toISOString() },
        },
        trx,
      );
      return {
        updated,
        propertyRevision: updatedProperty.revision,
        schemaRevision: updatedCollection.schemaRevision,
      };
    });
    await this.refreshCollectionSearchText(context.collection.id);
    await this.emitInvalidation(context, 'schema.changed');
    return {
      ...result.updated,
      revision: Number(result.updated.revision),
      propertyRevision: Number(result.propertyRevision),
      schemaRevision: Number(result.schemaRevision),
    };
  }

  async setValue(
    dto: SetCollectionValueDto,
    user: User,
    execution: CollectionMutationExecution = {},
  ) {
    const context = await this.loadContext(dto.collectionId, user, true);
    const page = await this.pages.findById(dto.recordPageId);
    if (!page) throw new NotFoundException('Record page not found');
    await this.pageAccess.validateCanEdit(page, user);

    const mutate = (trx: KyselyTransaction) =>
      this.writeValueInTransaction(dto, user, trx, execution);
    const cell = execution.trx
      ? await mutate(execution.trx)
      : await executeTx(this.db, mutate);
    if (!execution.trx) {
      await this.emitInvalidation(context, 'value.changed', dto.recordPageId, {
        propertyId: dto.propertyId,
        revision: cell.revision,
      });
    }
    return cell;
  }

  async notifyAgentRecordCreated(
    collectionId: string,
    recordPageId: string,
    user: User,
  ) {
    const context = await this.loadContext(collectionId, user, true);
    const page = await this.pages.findById(recordPageId);
    if (page) this.pageService.notifyCreated(page);
    await this.emitInvalidation(context, 'record.created', recordPageId);
  }

  async notifyAgentValueChanged(
    collectionId: string,
    recordPageId: string,
    propertyId: string,
    revision: number,
    user: User,
  ) {
    const context = await this.loadContext(collectionId, user, true);
    await this.emitInvalidation(context, 'value.changed', recordPageId, {
      propertyId,
      revision,
    });
  }

  async setTitle(dto: SetRecordTitleDto, user: User) {
    const context = await this.loadContext(dto.collectionId, user, true);
    const page = await this.pages.findById(dto.recordPageId);
    if (!page) throw new NotFoundException('Record page not found');
    await this.pageAccess.validateCanEdit(page, user);

    const result = await executeTx(this.db, async (trx) => {
      const record = await this.collections.findRecord(
        dto.collectionId,
        dto.recordPageId,
        trx,
        true,
      );
      if (!record) throw new NotFoundException('Record not found');
      const currentPage = await this.pages.findById(dto.recordPageId, {
        trx,
        withLock: true,
      });
      if (
        !currentPage ||
        currentPage.deletedAt ||
        currentPage.kind !== 'collection_record'
      ) {
        throw new NotFoundException('Active record page not found');
      }
      if (Number(record.titleRevision) !== dto.expectedRevision) {
        throw new ConflictException({
          code: 'COLLECTION_TITLE_CONFLICT',
          current: {
            value: currentPage.title ?? '',
            revision: Number(record.titleRevision),
          },
          attempted: { value: dto.title, revision: dto.expectedRevision },
        });
      }
      await this.pages.updatePage(
        {
          title: dto.title,
          lastUpdatedById: user.id,
          contributorIds: [
            ...new Set([...(currentPage.contributorIds ?? []), user.id]),
          ],
        },
        currentPage.id,
        trx,
      );
      await this.pageHistory.scheduleHistory(currentPage, [user.id], trx);
      const updated = await trx
        .updateTable('collectionRecords')
        .set({ titleRevision: sql`title_revision + 1`, updatedAt: new Date() })
        .where('collectionId', '=', dto.collectionId)
        .where('pageId', '=', dto.recordPageId)
        .where('titleRevision', '=', record.titleRevision)
        .returningAll()
        .executeTakeFirst();
      if (!updated) {
        throw new ConflictException({ code: 'COLLECTION_TITLE_CONFLICT' });
      }
      await this.collections.appendEvent(
        {
          collectionId: dto.collectionId,
          recordPageId: dto.recordPageId,
          actorId: user.id,
          actorType: 'user',
          operation: 'title.updated',
          baseRevision: record.titleRevision,
          committedRevision: updated.titleRevision,
          beforeValue: { value: currentPage.title ?? '' },
          afterValue: { value: dto.title },
        },
        trx,
      );
      return { value: dto.title, revision: Number(updated.titleRevision) };
    });
    await this.emitInvalidation(context, 'title.changed', dto.recordPageId, {
      revision: result.revision,
    });
    return result;
  }

  async updateView(dto: UpdateCollectionViewDto, user: User) {
    const currentView = await this.collections.findView(dto.viewId);
    if (!currentView || currentView.archivedAt) {
      throw new NotFoundException('Collection view not found');
    }
    const context = await this.loadContext(
      currentView.collectionId,
      user,
      true,
    );

    const updated = await executeTx(this.db, async (trx) => {
      const collection = await this.collections.findById(
        currentView.collectionId,
        trx,
        true,
      );
      if (!collection || collection.archivedAt) {
        throw new NotFoundException('Collection not found');
      }
      if (
        dto.expectedSchemaRevision !== undefined &&
        Number(collection.schemaRevision) !== dto.expectedSchemaRevision
      ) {
        throw this.schemaConflict(collection, dto.expectedSchemaRevision);
      }
      const view = await this.collections.findView(dto.viewId, trx, true);
      if (!view || view.archivedAt) {
        throw new NotFoundException('Collection view not found');
      }
      if (Number(view.revision) !== dto.expectedRevision) {
        throw this.revisionConflict('COLLECTION_VIEW_CONFLICT', view, dto);
      }
      const properties = await this.collections.listProperties(
        collection.id,
        false,
        trx,
      );
      const propertyMap = new Map(
        properties.map((property) => [
          property.id,
          property.type as CollectionPropertyType,
        ]),
      );
      let definition: CollectionViewDefinitionV1;
      try {
        definition = parseCollectionViewDefinition(dto.definition, propertyMap);
      } catch (error) {
        throw new BadRequestException((error as Error).message);
      }
      const creationDefaults = Object.entries(
        definition.creationDefaults ?? {},
      ).sort(([left], [right]) => left.localeCompare(right));
      for (const [propertyId, value] of creationDefaults) {
        const property = await this.collections.findProperty(
          propertyId,
          trx,
          true,
        );
        if (
          !property ||
          property.archivedAt ||
          property.collectionId !== view.collectionId
        ) {
          throw new BadRequestException(
            'Creation default property does not belong to this Collection',
          );
        }
        if (value !== null) {
          await this.normalizeValue(property, value, trx);
        }
      }
      const next = await trx
        .updateTable('collectionViews')
        .set({
          name: dto.name.trim(),
          definitionVersion: definition.definitionVersion,
          layout: definition.layout,
          visibleColumns: definition.visibleColumns as JsonValue,
          columnConfig: definition.columnConfig as JsonValue,
          layoutConfig: {
            pageSize: definition.pageSize,
            summaries: definition.summaries,
            creationDefaults: definition.creationDefaults,
            extensions: definition.extensions,
          } as JsonValue,
          filterAst: definition.filters as JsonValue,
          sortAst: definition.sorts as JsonValue,
          groupPropertyId: definition.group?.propertyId ?? null,
          revision: sql`revision + 1`,
          updatedById: user.id,
          updatedAt: new Date(),
        })
        .where('id', '=', view.id)
        .where('revision', '=', view.revision)
        .returningAll()
        .executeTakeFirst();
      if (!next) {
        throw this.revisionConflict('COLLECTION_VIEW_CONFLICT', view, dto);
      }
      await this.collections.appendEvent(
        {
          collectionId: view.collectionId,
          viewId: view.id,
          actorId: user.id,
          actorType: 'user',
          operation: 'view.updated',
          baseRevision: view.revision,
          committedRevision: next.revision,
          beforeValue: {
            name: view.name,
            definition: this.definitionFromView(view),
          } as JsonValue,
          afterValue: { name: next.name, definition } as JsonValue,
        },
        trx,
      );
      return next;
    });

    await this.audit.log({
      event: AuditEvent.COLLECTION_VIEW_UPDATED,
      resourceType: AuditResource.COLLECTION,
      resourceId: currentView.collectionId,
      spaceId: context.collection.spaceId,
      metadata: { viewId: updated.id },
    });
    await this.emitInvalidation(context, 'view.changed');
    return {
      ...updated,
      revision: Number(updated.revision),
      definition: this.definitionFromView(updated),
    };
  }

  async query(
    dto: QueryCollectionDto,
    user: User,
  ): Promise<CollectionQueryResult> {
    const context = await this.loadContext(dto.collectionId, user, false);
    const [properties, views] = await Promise.all([
      this.collections.listProperties(dto.collectionId),
      this.collections.listViews(dto.collectionId),
    ]);
    const view = dto.viewId
      ? views.find((candidate) => candidate.id === dto.viewId)
      : views[0];
    if (!view) throw new NotFoundException('Collection view not found');

    const propertyMap = new Map(
      properties.map((property) => [
        property.id,
        property.type as CollectionPropertyType,
      ]),
    );
    const saved = this.definitionFromView(view);
    let definition: CollectionViewDefinitionV1;
    try {
      definition = parseCollectionViewDefinition(
        {
          ...saved,
          ...(dto.filters
            ? {
                filters: dto.filters.map((filter) =>
                  collectionFilterSchema.parse(filter),
                ),
              }
            : {}),
          ...(dto.sorts
            ? {
                sorts: dto.sorts.map((sort) =>
                  collectionSortSchema.parse(sort),
                ),
              }
            : {}),
          ...(dto.group ? { group: dto.group } : {}),
          ...(dto.limit ? { pageSize: dto.limit } : {}),
        },
        propertyMap,
      );
    } catch (error) {
      throw new BadRequestException((error as Error).message);
    }

    const baseRows = await this.db
      .selectFrom('collectionRecords as r')
      .innerJoin('pages as p', 'p.id', 'r.pageId')
      .select([
        'r.pageId as pageId',
        'r.position as position',
        'r.titleRevision as titleRevision',
        'p.slugId as slugId',
        'p.title as title',
      ])
      .where('r.collectionId', '=', dto.collectionId)
      .where('p.deletedAt', 'is', null)
      .where(this.authorizedPagePredicate(user.id))
      .limit(MAX_QUERY_RECORDS + 1)
      .execute();

    if (baseRows.length > MAX_QUERY_RECORDS) {
      throw new BadRequestException({
        code: 'COLLECTION_QUERY_CAPACITY_EXCEEDED',
        message:
          'Collections v1 queries support at most ' +
          MAX_QUERY_RECORDS +
          ' authorized active records.',
      });
    }

    const pageIds = baseRows.map((row) => row.pageId);
    const values =
      pageIds.length === 0 || properties.length === 0
        ? []
        : await this.db
            .selectFrom('collectionValues')
            .selectAll()
            .where('recordPageId', 'in', pageIds)
            .where(
              'propertyId',
              'in',
              properties.map((property) => property.id),
            )
            .limit(MAX_QUERY_VALUES + 1)
            .execute();
    if (values.length > MAX_QUERY_VALUES) {
      throw new BadRequestException({
        code: 'COLLECTION_QUERY_CAPACITY_EXCEEDED',
        message:
          'Collections v1 queries support at most ' +
          MAX_QUERY_VALUES +
          ' populated cells.',
      });
    }
    const valuesByPage = new Map<string, Map<string, CollectionCellState>>();
    for (const value of values) {
      let recordValues = valuesByPage.get(value.recordPageId);
      if (!recordValues) {
        recordValues = new Map();
        valuesByPage.set(value.recordPageId, recordValues);
      }
      recordValues.set(value.propertyId, this.cellFromRow(value));
    }

    const rows: InternalRow[] = baseRows.map((row) => ({
      pageId: row.pageId,
      slugId: row.slugId,
      title: row.title ?? '',
      titleRevision: Number(row.titleRevision),
      canEdit: false,
      position: row.position,
      values: Object.freeze(
        Object.fromEntries(valuesByPage.get(row.pageId)?.entries() ?? []),
      ),
    }));

    const options = await this.collections.listOptions(
      properties.map((property) => property.id),
      true,
    );
    const optionLabels = new Map(
      options.map((option) => [option.id, option.name]),
    );
    const personIds = [
      ...new Set(values.map((value) => value.personUserId).filter(Boolean)),
    ] as string[];
    const people =
      personIds.length === 0
        ? []
        : await this.db
            .selectFrom('users')
            .select(['id', 'name', 'email'])
            .where('id', 'in', personIds)
            .execute();
    const personLabels = new Map(
      people.map((person) => [person.id, person.name ?? person.email]),
    );

    const filtered = rows.filter((row) =>
      definition.filters.every((filter) =>
        this.matchesFilter(
          row,
          filter,
          propertyMap,
          optionLabels,
          personLabels,
        ),
      ),
    );
    const querySorts: CollectionViewDefinitionV1['sorts'] = definition.group
      ? [
          {
            field: definition.group,
            direction:
              definition.sorts.find(
                (sort) =>
                  fieldReferenceKey(sort.field) ===
                  fieldReferenceKey(definition.group!),
              )?.direction ?? 'asc',
          },
          ...definition.sorts.filter(
            (sort) =>
              fieldReferenceKey(sort.field) !==
              fieldReferenceKey(definition.group!),
          ),
        ]
      : definition.sorts;
    filtered.sort((left, right) =>
      this.compareRows(
        left,
        right,
        querySorts,
        propertyMap,
        optionLabels,
        personLabels,
      ),
    );

    const sortKey = JSON.stringify({
      group: definition.group ?? null,
      sorts: querySorts,
    });
    let start = 0;
    if (dto.cursor) {
      const cursor = this.decodeCursor(dto.cursor);
      if (
        cursor.collectionId !== dto.collectionId ||
        cursor.viewId !== view.id ||
        cursor.schemaRevision !== Number(context.collection.schemaRevision) ||
        cursor.viewRevision !== Number(view.revision) ||
        cursor.sortKey !== sortKey
      ) {
        throw new BadRequestException({ code: 'COLLECTION_CURSOR_STALE' });
      }
      const index = filtered.findIndex((row) => row.pageId === cursor.pageId);
      if (index < 0) {
        throw new BadRequestException({
          code: 'COLLECTION_CURSOR_INVALIDATED',
        });
      }
      const currentTuple = this.sortTuple(
        filtered[index],
        querySorts,
        propertyMap,
        optionLabels,
        personLabels,
      );
      if (JSON.stringify(currentTuple) !== JSON.stringify(cursor.tuple)) {
        throw new BadRequestException({
          code: 'COLLECTION_CURSOR_INVALIDATED',
        });
      }
      start = index + 1;
    }

    const pageSize = dto.limit ?? definition.pageSize;
    const window = filtered.slice(start, start + pageSize);
    const permissions =
      await this.pagePermissions.filterAccessiblePageIdsWithPermissions(
        window.map((row) => row.pageId),
        user.id,
      );
    const permissionMap = new Map(
      permissions.map((permission) => [permission.id, permission]),
    );
    for (const row of window) {
      const permission = permissionMap.get(row.pageId);
      row.canEdit = permission?.hasAnyRestriction
        ? permission.canEdit
        : context.canEdit;
    }

    const hasNext = start + pageSize < filtered.length;
    const last = window.at(-1);
    const nextCursor =
      hasNext && last
        ? this.encodeCursor({
            collectionId: dto.collectionId,
            schemaRevision: Number(context.collection.schemaRevision),
            viewId: view.id,
            viewRevision: Number(view.revision),
            sortKey,
            tuple: this.sortTuple(
              last,
              querySorts,
              propertyMap,
              optionLabels,
              personLabels,
            ),
            pageId: last.pageId,
          })
        : null;

    const summaries = this.calculateSummaries(
      filtered,
      definition.summaries,
      propertyMap,
    );
    const groups = definition.group
      ? this.groupResults(
          filtered,
          definition.group,
          definition.summaries,
          propertyMap,
          optionLabels,
        )
      : undefined;
    return {
      collectionId: dto.collectionId,
      schemaRevision: Number(context.collection.schemaRevision),
      viewId: view.id,
      viewRevision: Number(view.revision),
      rows: Object.freeze(
        window.map(({ position: _position, ...row }) => Object.freeze(row)),
      ),
      nextCursor,
      total: filtered.length,
      summaries,
      groups,
    };
  }

  async events(dto: CollectionEventsDto, user: User) {
    await this.loadContext(dto.collectionId, user, false);
    return this.db
      .selectFrom('collectionEvents as e')
      .leftJoin('pages as p', 'p.id', 'e.recordPageId')
      .selectAll('e')
      .where('e.collectionId', '=', dto.collectionId)
      .where((eb) =>
        eb.or([
          eb.and([
            eb('e.recordPageId', 'is', null),
            eb.or([
              eb('e.operation', 'like', 'collection.%'),
              eb('e.operation', 'like', 'property.%'),
              eb('e.operation', 'like', 'option.%'),
              eb('e.operation', 'like', 'view.%'),
              eb('e.operation', 'like', 'import.%'),
            ]),
          ]),
          eb.and([
            eb('e.recordPageId', 'is not', null),
            eb('p.id', 'is not', null),
            this.authorizedPagePredicate(user.id),
          ]),
        ]),
      )
      .orderBy('e.createdAt', 'desc')
      .orderBy('e.id', 'desc')
      .limit(dto.limit ?? 50)
      .execute();
  }

  async exportCsv(collectionId: string, user: User) {
    const collection = await this.getCollection(collectionId, user);
    const rows = await this.exportableRows(collectionId, user);
    const headers = [
      'Title',
      ...collection.properties.map(
        (property) => `${property.name} [${property.id}]`,
      ),
    ];
    const csvRows = rows.map((row) => [
      row.title,
      ...collection.properties.map((property) => {
        const cell = row.values[property.id];
        if (!cell || cell.state !== 'set') return '';
        if (property.type === 'select' || property.type === 'status') {
          return (
            property.options.find((option) => option.id === cell.value)?.name ??
            cell.value
          );
        }
        if (property.type === 'person') {
          const person = collection.people.find(
            (candidate) => candidate.id === cell.value,
          );
          return person?.name ?? person?.email ?? cell.value;
        }
        return cell.value;
      }),
    ]);
    return {
      fileName: `${safeFileName(collection.page.title || 'collection')}.csv`,
      csv: stringifyCsv([headers, ...csvRows]),
      recordCount: rows.length,
      lossReport: [
        'CSV cannot distinguish absent values from explicit clears.',
        'Values that could execute as spreadsheet formulas are prefixed with an apostrophe.',
        'Cell revisions, record IDs, view definitions, option status groups and page bodies are not represented.',
        'Use the canonical Collection archive for a lossless round trip.',
      ],
    };
  }

  async previewCsv(dto: CollectionCsvPreviewDto, user: User) {
    const context = await this.loadContext(dto.collectionId, user, true);
    const collection = await this.getCollection(dto.collectionId, user);
    const parsed = parseCsv(dto.csv);
    if (parsed.length === 0) {
      throw new BadRequestException('CSV is empty');
    }
    const headers = parsed[0];
    const issues: ImportIssue[] = [];
    const propertyByHeader = new Map<
      string,
      (typeof collection.properties)[0]
    >();
    for (const property of collection.properties) {
      propertyByHeader.set(`${property.name} [${property.id}]`, property);
      const sameName = collection.properties.filter(
        (candidate) => candidate.name === property.name,
      );
      if (sameName.length === 1) propertyByHeader.set(property.name, property);
    }
    const titleIndex = headers.findIndex(
      (header) => header.trim().toLowerCase() === 'title',
    );
    if (titleIndex < 0) {
      issues.push({
        severity: 'error',
        column: 'Title',
        message: 'A Title column is required.',
      });
    }
    const columns = headers.map((header, index) => ({
      index,
      header,
      property: propertyByHeader.get(header),
    }));
    for (const column of columns) {
      if (column.index !== titleIndex && !column.property) {
        issues.push({
          severity: 'warning',
          column: column.header,
          message: 'Unknown column will be ignored.',
        });
      }
    }

    const rows: CsvImportRow[] = [];
    for (let index = 1; index < parsed.length; index += 1) {
      const source = parsed[index];
      if (source.every((value) => value === '')) continue;
      const values: Record<string, string> = {};
      for (const column of columns) {
        if (!column.property) continue;
        const raw = source[column.index] ?? '';
        if (raw === '') continue;
        const normalized = this.normalizeImportedValue(
          column.property,
          raw,
          collection,
        );
        if (normalized.error) {
          issues.push({
            severity: 'error',
            row: index + 1,
            column: column.header,
            message: normalized.error,
          });
        } else {
          values[column.property.id] = normalized.value!;
        }
      }
      rows.push({
        title: titleIndex >= 0 ? (source[titleIndex] ?? '') : '',
        values,
      });
    }
    const preview = {
      valid: !issues.some((issue) => issue.severity === 'error'),
      recordCount: rows.length,
      issues,
      lossReport: [
        'Empty CSV cells import as absent values; explicit clears cannot be recovered.',
        'Unknown columns remain in this staged preview and are not written to live storage.',
      ],
    };
    const stage = await this.collections.insertImportStage({
      collectionId: dto.collectionId,
      sourceType: 'csv',
      expectedSchemaRevision: context.collection.schemaRevision,
      sourcePayload: { rows } as JsonValue,
      preview: preview as JsonValue,
      createdById: user.id,
    });
    return {
      stageId: stage.id,
      expectedSchemaRevision: Number(context.collection.schemaRevision),
      ...preview,
    };
  }

  async exportCanonicalArchive(collectionId: string, user: User) {
    const collection = await this.getCollection(collectionId, user);
    const rows = await this.exportableArchiveRows(collectionId, user);
    const [archiveProperties, archiveViews, collectionPage] = await Promise.all(
      [
        this.collections.listProperties(collectionId, true),
        this.collections.listViews(collectionId, true),
        this.pages.findById(collection.page.id, {
          includeContent: true,
          includeTextContent: true,
        }),
      ],
    );
    if (!collectionPage) {
      throw new NotFoundException('Collection page not found');
    }
    const archiveOptions =
      archiveProperties.length > 0
        ? await this.collections.listOptions(
            archiveProperties.map((property) => property.id),
            true,
          )
        : [];
    const pageIds = rows.map((row) => row.pageId);
    const [recordRows, values] = await Promise.all([
      pageIds.length
        ? this.db
            .selectFrom('collectionRecords as record')
            .innerJoin('pages as page', 'page.id', 'record.pageId')
            .select([
              'record.pageId',
              'record.position',
              'record.titleRevision',
              'record.createdAt',
              'record.updatedAt',
              'page.slugId',
              'page.title',
              'page.content',
              'page.textContent',
              'page.deletedAt',
            ])
            .where('record.collectionId', '=', collectionId)
            .where('record.pageId', 'in', pageIds)
            .orderBy('record.position')
            .execute()
        : Promise.resolve([]),
      pageIds.length
        ? this.db
            .selectFrom('collectionValues')
            .selectAll()
            .where('recordPageId', 'in', pageIds)
            .execute()
        : Promise.resolve([]),
    ]);
    const valuesByPage = new Map<string, typeof values>();
    for (const value of values) {
      const list = valuesByPage.get(value.recordPageId) ?? [];
      list.push(value);
      valuesByPage.set(value.recordPageId, list);
    }
    return {
      format: 'wrenlore.collection',
      version: 1,
      exportedAt: new Date().toISOString(),
      collection: {
        id: collection.id,
        schemaRevision: collection.schemaRevision,
        page: {
          id: collection.page.id,
          slugId: collection.page.slugId,
          title: collection.page.title ?? '',
          position: collection.page.position,
          content: collectionPage.content ?? null,
          textContent: collectionPage.textContent ?? null,
        },
        properties: archiveProperties.map((property) => ({
          ...property,
          revision: Number(property.revision),
          options: archiveOptions
            .filter((option) => option.propertyId === property.id)
            .map((option) => ({
              ...option,
              revision: Number(option.revision),
            })),
        })),
        views: archiveViews.map((view) => ({
          ...view,
          revision: Number(view.revision),
          definition: this.definitionFromView(view),
        })),
        records: recordRows.map((record) => ({
          page: {
            id: record.pageId,
            slugId: record.slugId,
            title: record.title ?? '',
            content: record.content,
            textContent: record.textContent,
          },
          position: record.position,
          titleRevision: Number(record.titleRevision),
          archivedAt: record.deletedAt?.toISOString() ?? null,
          createdAt: record.createdAt,
          updatedAt: record.updatedAt,
          values: (valuesByPage.get(record.pageId) ?? []).map((value) => ({
            ...value,
            revision: Number(value.revision),
            dateValue: value.dateValue
              ? value.dateValue instanceof Date
                ? value.dateValue.toISOString().slice(0, 10)
                : String(value.dateValue).slice(0, 10)
              : null,
          })),
        })),
      },
    };
  }

  async previewCanonicalArchive(
    dto: CollectionCanonicalPreviewDto,
    user: User,
  ) {
    await this.validateCreatePermission(
      { title: 'Imported Collection', spaceId: dto.spaceId },
      user,
    );
    const archive = dto.archive as any;
    const issues = this.validateCanonicalArchive(archive);
    const personIds = [
      ...new Set<string>(
        (archive?.collection?.records ?? []).flatMap((record: any) =>
          (record?.values ?? [])
            .filter(
              (value: any) =>
                value?.valueType === 'person' &&
                value?.isSet === true &&
                typeof value?.personUserId === 'string',
            )
            .map((value: any) => value.personUserId),
        ),
      ),
    ];
    if (personIds.length > 0) {
      const members = await this.db
        .selectFrom('users')
        .select('id')
        .where('workspaceId', '=', user.workspaceId)
        .where('id', 'in', personIds)
        .where('deletedAt', 'is', null)
        .where('deactivatedAt', 'is', null)
        .execute();
      const memberIds = new Set(members.map((member) => member.id));
      for (const personId of personIds) {
        if (!memberIds.has(personId)) {
          issues.push({
            severity: 'error',
            message: `Person value references user ${personId}, who is not an active user in this workspace.`,
          });
        }
      }
    }
    if (archive?.collection?.schemaRevision !== dto.expectedSchemaRevision) {
      issues.push({
        severity: 'error',
        message:
          'Archive schema revision does not match the requested revision.',
      });
    }
    const preview = {
      valid: !issues.some((issue) => issue.severity === 'error'),
      recordCount: Array.isArray(archive?.collection?.records)
        ? archive.collection.records.length
        : 0,
      propertyCount: Array.isArray(archive?.collection?.properties)
        ? archive.collection.properties.length
        : 0,
      issues,
      lossReport: [],
      spaceId: dto.spaceId,
    };
    const stage = await this.collections.insertImportStage({
      collectionId: null,
      sourceType: 'canonical',
      expectedSchemaRevision: dto.expectedSchemaRevision,
      sourcePayload: { archive, spaceId: dto.spaceId } as JsonValue,
      preview: preview as JsonValue,
      createdById: user.id,
    });
    return {
      stageId: stage.id,
      expectedSchemaRevision: dto.expectedSchemaRevision,
      ...preview,
    };
  }

  async commitImport(
    dto: CollectionImportCommitDto,
    user: User,
    workspace: Workspace,
  ) {
    const stage = await this.collections.findImportStage(dto.stageId);
    if (!stage || stage.status !== 'pending') {
      throw new NotFoundException('Pending import stage not found');
    }
    if (
      stage.createdById !== user.id ||
      Number(stage.expectedSchemaRevision) !== dto.expectedSchemaRevision
    ) {
      throw new ConflictException({ code: 'COLLECTION_IMPORT_STALE' });
    }
    const preview = stage.preview as any;
    if (!preview?.valid) {
      throw new BadRequestException(
        'Import preview contains errors. The stage remains unchanged.',
      );
    }
    if (stage.sourceType === 'canonical') {
      return this.commitCanonicalImport(stage, user, workspace);
    }
    return this.commitCsvImport(stage, user, workspace);
  }

  private async exportableArchiveRows(
    collectionId: string,
    user: User,
  ): Promise<Array<{ pageId: string }>> {
    const [allCount, authorizedRows] = await Promise.all([
      this.db
        .selectFrom('collectionRecords')
        .select(({ fn }) => fn.countAll<number>().as('count'))
        .where('collectionId', '=', collectionId)
        .executeTakeFirstOrThrow(),
      this.db
        .selectFrom('collectionRecords as record')
        .innerJoin('pages as p', 'p.id', 'record.pageId')
        .select('record.pageId')
        .where('record.collectionId', '=', collectionId)
        .where(this.authorizedPagePredicate(user.id))
        .orderBy('record.position')
        .execute(),
    ]);
    if (Number(allCount.count) !== authorizedRows.length) {
      throw new ForbiddenException(
        'A complete export requires access to every record.',
      );
    }
    return authorizedRows;
  }

  private async exportableRows(collectionId: string, user: User) {
    const [allCount, baseRows, properties] = await Promise.all([
      this.db
        .selectFrom('collectionRecords as record')
        .innerJoin('pages as page', 'page.id', 'record.pageId')
        .select(({ fn }) => fn.countAll<number>().as('count'))
        .where('record.collectionId', '=', collectionId)
        .where('page.deletedAt', 'is', null)
        .executeTakeFirstOrThrow(),
      this.db
        .selectFrom('collectionRecords as record')
        .innerJoin('pages as p', 'p.id', 'record.pageId')
        .select([
          'record.pageId',
          'record.titleRevision',
          'record.position',
          'p.slugId',
          'p.title',
        ])
        .where('record.collectionId', '=', collectionId)
        .where('p.deletedAt', 'is', null)
        .where(this.authorizedPagePredicate(user.id))
        .orderBy('record.position')
        .execute(),
      this.collections.listProperties(collectionId),
    ]);
    if (Number(allCount.count) !== baseRows.length) {
      throw new ForbiddenException(
        'A complete export requires access to every active record.',
      );
    }
    const pageIds = baseRows.map((row) => row.pageId);
    const values =
      pageIds.length === 0 || properties.length === 0
        ? []
        : await this.db
            .selectFrom('collectionValues')
            .selectAll()
            .where('recordPageId', 'in', pageIds)
            .where(
              'propertyId',
              'in',
              properties.map((property) => property.id),
            )
            .execute();
    const byPage = new Map<string, Record<string, CollectionCellState>>();
    for (const value of values) {
      const current = byPage.get(value.recordPageId) ?? {};
      current[value.propertyId] = this.cellFromRow(value);
      byPage.set(value.recordPageId, current);
    }
    return baseRows.map((row) => ({
      pageId: row.pageId,
      slugId: row.slugId,
      title: row.title ?? '',
      titleRevision: Number(row.titleRevision),
      canEdit: true,
      position: row.position,
      values: byPage.get(row.pageId) ?? {},
    }));
  }

  private normalizeImportedValue(
    property: any,
    raw: string,
    collection: Awaited<ReturnType<CollectionService['getCollection']>>,
  ): { value?: string; error?: string } {
    if (property.type === 'text') return { value: raw };
    if (property.type === 'number') {
      const value = raw.trim();
      return /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(value)
        ? { value }
        : { error: 'Invalid decimal number.' };
    }
    if (property.type === 'date') {
      const value = raw.trim();
      const date = new Date(`${value}T00:00:00.000Z`);
      return /^\d{4}-\d{2}-\d{2}$/.test(value) &&
        !Number.isNaN(date.valueOf()) &&
        date.toISOString().slice(0, 10) === value
        ? { value }
        : { error: 'Date must be a real calendar date in YYYY-MM-DD form.' };
    }
    if (property.type === 'select' || property.type === 'status') {
      const matches = property.options.filter(
        (option: any) =>
          !option.archivedAt &&
          (option.id === raw ||
            option.name.toLowerCase() === raw.toLowerCase()),
      );
      return matches.length === 1
        ? { value: matches[0].id }
        : {
            error:
              matches.length > 1
                ? 'Option name is ambiguous.'
                : 'No active option matches this value.',
          };
    }
    const people = collection.people.filter(
      (person) =>
        person.id === raw ||
        person.email.toLowerCase() === raw.toLowerCase() ||
        person.name?.toLowerCase() === raw.toLowerCase(),
    );
    return people.length === 1
      ? { value: people[0].id }
      : {
          error:
            people.length > 1
              ? 'Person name is ambiguous; use an email address.'
              : 'No active workspace member matches this value.',
        };
  }

  private validateCanonicalArchive(archive: any): ImportIssue[] {
    const issues: ImportIssue[] = [];
    const error = (message: string) =>
      issues.push({ severity: 'error', message });
    const validatePageContent = (content: unknown, label: string) => {
      if (content === null || content === undefined) return;
      try {
        jsonToNode(content);
      } catch {
        error(label + ' content must be valid ProseMirror JSON.');
      }
    };
    if (archive?.format !== 'wrenlore.collection' || archive?.version !== 1) {
      error('Unsupported canonical Collection archive format or version.');
    }
    const collection = archive?.collection;
    if (
      !collection ||
      typeof collection.id !== 'string' ||
      !collection.page ||
      typeof collection.page.id !== 'string' ||
      !Array.isArray(collection.properties) ||
      !Array.isArray(collection.views) ||
      !Array.isArray(collection.records)
    ) {
      error('Archive is missing required Collection structures.');
    }
    const ids = new Set<string>();
    const add = (id: unknown, label: string) => {
      if (typeof id !== 'string' || !isUuid(id)) {
        error(`${label} has an invalid ID.`);
      } else if (ids.has(id)) {
        error(`${label} reuses ID ${id}.`);
      } else {
        ids.add(id);
      }
    };
    if (!collection) return issues;

    add(collection.id, 'Collection');
    add(collection.page?.id, 'Collection page');
    if (
      !Number.isInteger(collection.schemaRevision) ||
      collection.schemaRevision < 1
    ) {
      error('Collection schema revision must be a positive integer.');
    }
    if (
      typeof collection.page?.title !== 'string' ||
      collection.page.title.length > 255
    ) {
      error(
        'Collection page title must be a string of at most 255 characters.',
      );
    }
    if (
      typeof collection.page?.slugId !== 'string' ||
      !collection.page.slugId.trim()
    ) {
      error('Collection page needs a non-empty slug ID.');
    }
    if (
      collection.page?.textContent !== null &&
      typeof collection.page?.textContent !== 'string'
    ) {
      error('Collection page text content must be a string or null.');
    }
    validatePageContent(collection.page?.content, 'Collection page');

    const propertyTypes = new Map<string, CollectionPropertyType>();
    const optionIds = new Map<string, Set<string>>();
    for (const property of collection.properties ?? []) {
      add(property?.id, 'Property');
      if (typeof property?.name !== 'string' || property.name.length > 255) {
        error('Every property needs a name of at most 255 characters.');
      }
      if (!collectionPropertyTypes.includes(property?.type)) {
        error(`Property ${property?.id ?? '(unknown)'} has an invalid type.`);
        continue;
      }
      propertyTypes.set(property.id, property.type);
      if (!Number.isInteger(property.revision) || property.revision < 1) {
        error(`Property ${property.id} has an invalid revision.`);
      }
      if (typeof property.position !== 'string' || !property.position) {
        error(`Property ${property.id} has an invalid position.`);
      }
      try {
        this.validatePropertyConfig(property.type, property.config ?? {});
      } catch {
        error(`Property ${property.id} has invalid configuration.`);
      }
      if (!Array.isArray(property.options)) {
        error(`Property ${property.id} options must be an array.`);
        continue;
      }
      const propertyOptionIds = new Set<string>();
      optionIds.set(property.id, propertyOptionIds);
      for (const option of property.options) {
        add(option?.id, 'Option');
        if (typeof option?.id === 'string') propertyOptionIds.add(option.id);
        if (typeof option?.name !== 'string' || option.name.length > 255) {
          error(`Property ${property.id} has an option with an invalid name.`);
        }
        if (!Number.isInteger(option?.revision) || option.revision < 1) {
          error(`Option ${option?.id ?? '(unknown)'} has an invalid revision.`);
        }
        if (typeof option?.position !== 'string' || !option.position) {
          error(`Option ${option?.id ?? '(unknown)'} has an invalid position.`);
        }
        if (
          property.type === 'status' &&
          !['not_started', 'in_progress', 'complete'].includes(
            option?.statusGroup,
          )
        ) {
          error(
            `Status option ${option?.id ?? '(unknown)'} has no valid group.`,
          );
        }
        if (
          property.type === 'select' &&
          option?.statusGroup !== null &&
          option?.statusGroup !== undefined
        ) {
          error(
            `Select option ${option?.id ?? '(unknown)'} cannot have a status group.`,
          );
        }
      }
    }

    let activeViewCount = 0;
    for (const view of collection.views ?? []) {
      add(view?.id, 'View');
      if (view?.archivedAt === null || view?.archivedAt === undefined) {
        activeViewCount += 1;
      }
      if (typeof view?.name !== 'string' || view.name.length > 255) {
        error('Every view needs a name of at most 255 characters.');
      }
      if (!Number.isInteger(view?.revision) || view.revision < 1) {
        error(`View ${view?.id ?? '(unknown)'} has an invalid revision.`);
      }
      if (typeof view?.position !== 'string' || !view.position) {
        error(`View ${view?.id ?? '(unknown)'} has an invalid position.`);
      }
      try {
        parseCollectionViewDefinition(view?.definition, propertyTypes);
      } catch {
        error(`View ${view?.id ?? '(unknown)'} has an invalid definition.`);
      }
    }
    if (activeViewCount === 0) {
      error('Canonical Collection archive needs at least one active view.');
    }

    const typedColumns = [
      'textValue',
      'numberValue',
      'dateValue',
      'optionId',
      'personUserId',
    ] as const;
    const expectedColumn: Record<CollectionPropertyType, string> = {
      text: 'textValue',
      number: 'numberValue',
      date: 'dateValue',
      select: 'optionId',
      status: 'optionId',
      person: 'personUserId',
    };
    for (const record of collection.records ?? []) {
      const recordPage = record?.page;
      add(recordPage?.id, 'Record page');
      if (!recordPage || typeof recordPage !== 'object') {
        error('Every record needs a page.');
        continue;
      }
      const recordPageId =
        typeof recordPage.id === 'string' ? recordPage.id : '(unknown)';
      if (
        typeof recordPage.title !== 'string' ||
        recordPage.title.length > 255
      ) {
        error('Every record page needs a title of at most 255 characters.');
      }
      if (typeof recordPage.slugId !== 'string' || !recordPage.slugId.trim()) {
        error(`Record ${recordPageId} needs a non-empty slug ID.`);
      }
      if (
        recordPage.textContent !== null &&
        typeof recordPage.textContent !== 'string'
      ) {
        error(`Record ${recordPageId} text content must be a string or null.`);
      }
      validatePageContent(recordPage.content, 'Record ' + recordPageId);
      if (typeof record?.position !== 'string' || !record.position) {
        error(
          `Record ${record?.page?.id ?? '(unknown)'} has an invalid position.`,
        );
      }
      if (
        !Number.isInteger(record?.titleRevision) ||
        record.titleRevision < 0
      ) {
        error(
          `Record ${record?.page?.id ?? '(unknown)'} has an invalid title revision.`,
        );
      }
      if (
        record?.archivedAt !== null &&
        record?.archivedAt !== undefined &&
        (typeof record.archivedAt !== 'string' ||
          Number.isNaN(new Date(record.archivedAt).valueOf()))
      ) {
        error('Record ' + recordPageId + ' has an invalid archive timestamp.');
      }
      if (!Array.isArray(record?.values)) {
        error(
          `Record ${record?.page?.id ?? '(unknown)'} values must be an array.`,
        );
        continue;
      }
      const seenProperties = new Set<string>();
      for (const value of record.values) {
        add(value?.id, 'Value');
        const type = propertyTypes.get(value?.propertyId);
        if (!type) {
          error(
            `Value ${value?.id ?? '(unknown)'} references an unknown property.`,
          );
          continue;
        }
        if (seenProperties.has(value.propertyId)) {
          error(
            `Record ${recordPageId} has more than one value for property ${value.propertyId}.`,
          );
        }
        seenProperties.add(value.propertyId);
        if (value.valueType !== type) {
          error(`Value ${value.id} does not match its property type.`);
        }
        if (!Number.isInteger(value.revision) || value.revision < 1) {
          error(`Value ${value.id} has an invalid revision.`);
        }
        if (typeof value.isSet !== 'boolean') {
          error(`Value ${value.id} has an invalid set/clear state.`);
          continue;
        }
        const populated = typedColumns.filter(
          (column) => value[column] !== null && value[column] !== undefined,
        );
        if (!value.isSet) {
          if (populated.length > 0) {
            error(`Cleared value ${value.id} contains typed data.`);
          }
          continue;
        }
        if (populated.length !== 1 || populated[0] !== expectedColumn[type]) {
          error(`Set value ${value.id} has invalid typed storage.`);
          continue;
        }
        if (type === 'text' && typeof value.textValue !== 'string') {
          error(`Text value ${value.id} is not a string.`);
        } else if (
          type === 'number' &&
          !/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(String(value.numberValue))
        ) {
          error(`Number value ${value.id} is invalid.`);
        } else if (type === 'date') {
          const date = String(value.dateValue);
          const parsed = new Date(`${date}T00:00:00.000Z`);
          if (
            !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
            Number.isNaN(parsed.valueOf()) ||
            parsed.toISOString().slice(0, 10) !== date
          ) {
            error(`Date value ${value.id} is invalid.`);
          }
        } else if (
          (type === 'select' || type === 'status') &&
          !optionIds.get(value.propertyId)?.has(value.optionId)
        ) {
          error(`Option value ${value.id} references an unknown option.`);
        } else if (type === 'person' && !isUuid(value.personUserId)) {
          error(`Person value ${value.id} has an invalid user ID.`);
        }
      }
    }
    return issues;
  }

  private async commitCsvImport(stage: any, user: User, workspace: Workspace) {
    if (!stage.collectionId)
      throw new BadRequestException('CSV stage is invalid');
    const context = await this.loadContext(stage.collectionId, user, true);
    if (context.collection.workspaceId !== workspace.id) {
      throw new NotFoundException('Collection not found');
    }
    const payload = stage.sourcePayload as { rows: CsvImportRow[] };
    const created = await executeTx(this.db, async (trx) => {
      const lockedStage = await this.collections.findImportStage(
        stage.id,
        trx,
        true,
      );
      const collection = await this.collections.findById(
        stage.collectionId,
        trx,
        true,
      );
      if (
        !lockedStage ||
        lockedStage.status !== 'pending' ||
        !collection ||
        Number(collection.schemaRevision) !==
          Number(stage.expectedSchemaRevision)
      ) {
        throw new ConflictException({ code: 'COLLECTION_IMPORT_STALE' });
      }
      const pages: Page[] = [];
      let last = await trx
        .selectFrom('collectionRecords')
        .select('position')
        .where('collectionId', '=', collection.id)
        .orderBy('position', 'desc')
        .limit(1)
        .executeTakeFirst();
      for (const row of payload.rows) {
        const page = await this.pageService.create(
          user.id,
          workspace.id,
          {
            title: row.title,
            spaceId: collection.spaceId,
            parentPageId: collection.pageId,
          },
          trx,
          'collection_record',
        );
        const position = generateJitteredKeyBetween(
          last?.position ?? null,
          null,
        );
        await this.collections.insertRecord(
          {
            collectionId: collection.id,
            pageId: page.id,
            position,
            createdById: user.id,
          },
          trx,
        );
        last = { position };
        for (const [propertyId, value] of Object.entries(row.values)) {
          await this.writeValueInTransaction(
            {
              collectionId: collection.id,
              recordPageId: page.id,
              propertyId,
              expectedRevision: 0,
              value,
            },
            user,
            trx,
          );
        }
        pages.push(page);
      }
      await this.collections.appendEvent(
        {
          collectionId: collection.id,
          actorId: user.id,
          actorType: 'user',
          operation: 'import.csv.committed',
          committedRevision: collection.schemaRevision,
          afterValue: { stageId: stage.id, records: pages.length },
        },
        trx,
      );
      await trx
        .updateTable('collectionImportStages')
        .set({ status: 'committed', committedAt: new Date() })
        .where('id', '=', stage.id)
        .execute();
      return pages;
    });
    for (const page of created) this.pageService.notifyCreated(page);
    await this.audit.logWithContext(
      {
        event: AuditEvent.COLLECTION_IMPORT_COMMITTED,
        resourceType: AuditResource.COLLECTION,
        resourceId: stage.collectionId,
        spaceId: context.collection.spaceId,
        metadata: {
          stageId: stage.id,
          sourceType: 'csv',
          records: created.length,
        },
      },
      { workspaceId: workspace.id, actorId: user.id },
    );
    await this.emitInvalidation(context, 'import.committed');
    return {
      committed: true,
      collectionId: stage.collectionId,
      records: created.length,
    };
  }

  private async commitCanonicalImport(
    stage: any,
    user: User,
    workspace: Workspace,
  ) {
    const payload = stage.sourcePayload as any;
    const archive = payload.archive;
    const source = archive.collection;
    await this.validateCreatePermission(
      { title: source.page.title, spaceId: payload.spaceId },
      user,
    );
    try {
      await executeTx(this.db, async (trx) => {
        const locked = await this.collections.findImportStage(
          stage.id,
          trx,
          true,
        );
        if (!locked || locked.status !== 'pending') {
          throw new ConflictException({ code: 'COLLECTION_IMPORT_STALE' });
        }
        const personIds = [
          ...new Set(
            source.records
              .flatMap((record: any) => record.values ?? [])
              .filter(
                (value: any) =>
                  value.valueType === 'person' &&
                  value.isSet &&
                  typeof value.personUserId === 'string',
              )
              .map((value: any) => value.personUserId),
          ),
        ] as string[];
        if (personIds.length > 0) {
          const activePeople = await trx
            .selectFrom('users')
            .select('id')
            .where('id', 'in', personIds)
            .where('workspaceId', '=', workspace.id)
            .where('deletedAt', 'is', null)
            .where('deactivatedAt', 'is', null)
            .execute();
          if (activePeople.length !== personIds.length) {
            throw new BadRequestException(
              'Canonical Person values must reference current workspace users',
            );
          }
        }
        await trx
          .insertInto('pages')
          .values({
            id: source.page.id,
            slugId: source.page.slugId,
            title: source.page.title,
            content: source.page.content ?? null,
            textContent: source.page.textContent ?? null,
            position:
              source.page.position ?? generateJitteredKeyBetween(null, null),
            spaceId: payload.spaceId,
            workspaceId: workspace.id,
            creatorId: user.id,
            lastUpdatedById: user.id,
            kind: 'collection',
          })
          .execute();
        await trx
          .insertInto('collections')
          .values({
            id: source.id,
            pageId: source.page.id,
            workspaceId: workspace.id,
            spaceId: payload.spaceId,
            schemaRevision: source.schemaRevision,
            createdById: user.id,
          })
          .execute();
        for (const property of source.properties) {
          await trx
            .insertInto('collectionProperties')
            .values({
              id: property.id,
              collectionId: source.id,
              name: property.name,
              type: property.type,
              config: property.config ?? {},
              position: property.position,
              revision: property.revision,
              createdById: user.id,
              updatedById: user.id,
              archivedAt: property.archivedAt ?? null,
            })
            .execute();
          for (const option of property.options ?? []) {
            await trx
              .insertInto('collectionPropertyOptions')
              .values({
                id: option.id,
                propertyId: property.id,
                name: option.name,
                color: option.color ?? 'gray',
                position: option.position,
                statusGroup: option.statusGroup ?? null,
                revision: option.revision,
                archivedAt: option.archivedAt ?? null,
              })
              .execute();
          }
        }
        for (const view of source.views) {
          const definition = view.definition;
          await trx
            .insertInto('collectionViews')
            .values({
              id: view.id,
              collectionId: source.id,
              name: view.name,
              layout: 'table',
              definitionVersion: definition.definitionVersion,
              position: view.position,
              visibleColumns: definition.visibleColumns,
              columnConfig: definition.columnConfig,
              layoutConfig: {
                pageSize: definition.pageSize,
                summaries: definition.summaries,
                creationDefaults: definition.creationDefaults,
                extensions: definition.extensions ?? {},
              },
              filterAst: definition.filters,
              sortAst: definition.sorts,
              groupPropertyId: definition.group?.propertyId ?? null,
              revision: view.revision,
              archivedAt: view.archivedAt ?? null,
              createdById: user.id,
              updatedById: user.id,
            })
            .execute();
        }
        for (const record of source.records) {
          await trx
            .insertInto('pages')
            .values({
              id: record.page.id,
              slugId: record.page.slugId,
              title: record.page.title,
              content: record.page.content ?? null,
              textContent: record.page.textContent ?? null,
              position: record.position,
              parentPageId: source.page.id,
              spaceId: payload.spaceId,
              workspaceId: workspace.id,
              creatorId: user.id,
              lastUpdatedById: user.id,
              kind: 'collection_record',
              deletedAt: record.archivedAt ? new Date(record.archivedAt) : null,
              deletedById: record.archivedAt ? user.id : null,
            })
            .execute();
          await trx
            .insertInto('collectionRecords')
            .values({
              collectionId: source.id,
              pageId: record.page.id,
              position: record.position,
              titleRevision: record.titleRevision,
              createdById: user.id,
            })
            .execute();
          for (const value of record.values ?? []) {
            await trx
              .insertInto('collectionValues')
              .values({
                id: value.id,
                collectionId: source.id,
                recordPageId: record.page.id,
                propertyId: value.propertyId,
                valueType: value.valueType,
                isSet: value.isSet,
                textValue: value.textValue ?? null,
                numberValue: value.numberValue ?? null,
                dateValue: value.dateValue ?? null,
                optionId: value.optionId ?? null,
                personUserId: value.personUserId ?? null,
                revision: value.revision,
                updatedById: user.id,
                agentName: value.agentName ?? null,
              })
              .execute();
          }
          await this.refreshRecordSearchText(record.page.id, trx);
        }
        await this.collections.appendEvent(
          {
            collectionId: source.id,
            actorId: user.id,
            actorType: 'user',
            operation: 'import.canonical.committed',
            committedRevision: source.schemaRevision,
            afterValue: { stageId: stage.id },
          },
          trx,
        );
        await trx
          .updateTable('collectionImportStages')
          .set({
            collectionId: source.id,
            status: 'committed',
            committedAt: new Date(),
          })
          .where('id', '=', stage.id)
          .execute();
      });
    } catch (error) {
      if ((error as { code?: string }).code === '23505') {
        throw new ConflictException({
          code: 'COLLECTION_ARCHIVE_ID_CONFLICT',
          message: 'One or more canonical IDs already exist.',
        });
      }
      throw error;
    }
    const imported = await this.getCollection(source.id, user);
    this.pageService.notifyCreated(imported.page);
    await this.audit.logWithContext(
      {
        event: AuditEvent.COLLECTION_ARCHIVE_IMPORTED,
        resourceType: AuditResource.COLLECTION,
        resourceId: source.id,
        spaceId: payload.spaceId,
        metadata: { stageId: stage.id, sourceType: 'canonical' },
      },
      { workspaceId: workspace.id, actorId: user.id },
    );
    return { committed: true, collectionId: source.id, page: imported.page };
  }

  private async validateCreatePermission(dto: CreateCollectionDto, user: User) {
    if (dto.parentPageId) {
      const parent = await this.pages.findById(dto.parentPageId);
      if (!parent || parent.deletedAt || parent.spaceId !== dto.spaceId) {
        throw new NotFoundException('Parent page not found');
      }
      if (parent.kind === 'collection_record') {
        throw new BadRequestException(
          'A Collection cannot be created below a record',
        );
      }
      await this.pageAccess.validateCanEdit(parent, user);
      return;
    }
    const ability = await this.spaceAbility.createForUser(user, dto.spaceId);
    if (ability.cannot(SpaceCaslAction.Create, SpaceCaslSubject.Page)) {
      throw new ForbiddenException();
    }
  }

  private async loadContext(
    collectionId: string,
    user: User,
    requireEdit: boolean,
  ): Promise<CollectionContext> {
    const collection = await this.collections.findById(collectionId);
    if (!collection || collection.archivedAt) {
      throw new NotFoundException('Collection not found');
    }
    const page = await this.pages.findById(collection.pageId);
    if (!page || page.deletedAt || page.kind !== 'collection') {
      throw new NotFoundException('Collection page not found');
    }
    if (requireEdit) {
      await this.pageAccess.validateCanEdit(page, user);
      return { collection, page, canEdit: true };
    }
    const permissions = await this.pageAccess.validateCanViewWithPermissions(
      page,
      user,
    );
    return { collection, page, canEdit: permissions.canEdit };
  }

  private validatePropertyConfig(
    type: CollectionPropertyType,
    config: Record<string, unknown>,
  ) {
    const keys = new Set(Object.keys(config));
    const allowed =
      type === 'number'
        ? new Set(['format', 'currency', 'scale'])
        : type === 'date'
          ? new Set(['format'])
          : type === 'person'
            ? new Set(['allowMultiple'])
            : new Set<string>();
    for (const key of keys) {
      if (!allowed.has(key)) {
        throw new BadRequestException(
          `Unsupported ${type} property config: ${key}`,
        );
      }
    }
    if (
      type === 'number' &&
      config.scale !== undefined &&
      (!Number.isInteger(config.scale) ||
        Number(config.scale) < 0 ||
        Number(config.scale) > 12)
    ) {
      throw new BadRequestException(
        'Number scale must be an integer from 0 to 12',
      );
    }
    if (
      type === 'number' &&
      config.format !== undefined &&
      config.format !== 'plain'
    ) {
      throw new BadRequestException('Collections v1 supports plain numbers');
    }
    if (
      type === 'person' &&
      config.allowMultiple !== false &&
      config.allowMultiple !== undefined
    ) {
      throw new BadRequestException(
        'Person is single-select in Collections v1',
      );
    }
  }

  private async writeValueInTransaction(
    dto: SetCollectionValueDto,
    user: User,
    trx: KyselyTransaction,
    execution: CollectionMutationExecution = {},
  ): Promise<CollectionCellState> {
    const record = await this.collections.findRecord(
      dto.collectionId,
      dto.recordPageId,
      trx,
      true,
    );
    if (!record) throw new NotFoundException('Record not found');
    const page = await this.pages.findById(dto.recordPageId, {
      trx,
      withLock: true,
    });
    if (!page || page.deletedAt || page.kind !== 'collection_record') {
      throw new NotFoundException('Active record page not found');
    }
    const property = await this.collections.findProperty(
      dto.propertyId,
      trx,
      true,
    );
    if (
      !property ||
      property.archivedAt ||
      property.collectionId !== dto.collectionId
    ) {
      throw new NotFoundException('Property not found');
    }
    const current = await this.collections.findValue(
      dto.recordPageId,
      dto.propertyId,
      trx,
      true,
    );
    const currentRevision = current ? Number(current.revision) : 0;
    if (currentRevision !== dto.expectedRevision) {
      throw new ConflictException({
        code: 'COLLECTION_VALUE_CONFLICT',
        current: current
          ? this.cellFromRow(current)
          : { state: 'absent', revision: 0 },
        attempted: {
          clear: dto.clear === true,
          value: dto.value,
          expectedRevision: dto.expectedRevision,
        },
      });
    }
    if (dto.clear === true && !current) {
      return { state: 'absent', revision: 0 };
    }

    const normalized = dto.clear
      ? null
      : await this.normalizeValue(property, dto.value, trx);
    const nextRevision = currentRevision + 1;
    const payload = this.valueColumns(
      property.type as CollectionPropertyType,
      normalized,
      dto.clear === true,
    );

    let saved: CollectionValue;
    if (current) {
      const updated = await trx
        .updateTable('collectionValues')
        .set({
          ...payload,
          revision: nextRevision,
          updatedById: user.id,
          updatedAt: new Date(),
        })
        .where('id', '=', current.id)
        .where('revision', '=', current.revision)
        .returningAll()
        .executeTakeFirst();
      if (!updated) {
        const latest = await this.collections.findValue(
          dto.recordPageId,
          dto.propertyId,
          trx,
        );
        throw new ConflictException({
          code: 'COLLECTION_VALUE_CONFLICT',
          current: latest
            ? this.cellFromRow(latest)
            : { state: 'absent', revision: 0 },
          attempted: dto,
        });
      }
      saved = updated;
    } else {
      try {
        saved = await this.collections.insertValue(
          {
            collectionId: dto.collectionId,
            recordPageId: dto.recordPageId,
            propertyId: dto.propertyId,
            valueType: property.type,
            ...payload,
            revision: 1,
            updatedById: user.id,
          },
          trx,
        );
      } catch (error) {
        if ((error as { code?: string }).code === '23505') {
          throw new ConflictException({ code: 'COLLECTION_VALUE_CONFLICT' });
        }
        throw error;
      }
    }

    await this.collections.appendEvent(
      {
        collectionId: dto.collectionId,
        recordPageId: dto.recordPageId,
        propertyId: dto.propertyId,
        actorId: user.id,
        actorType: execution.actorType ?? 'user',
        agentName: execution.agentName,
        requestKey: execution.requestKey,
        operation: dto.clear ? 'value.cleared' : 'value.set',
        baseRevision: currentRevision,
        committedRevision: saved.revision,
        beforeValue: current ? (this.cellFromRow(current) as JsonValue) : null,
        afterValue: this.cellFromRow(saved) as JsonValue,
      },
      trx,
    );
    await this.refreshRecordSearchText(dto.recordPageId, trx);
    return this.cellFromRow(saved);
  }

  private async refreshCollectionSearchText(collectionId: string) {
    const records = await this.db
      .selectFrom('collectionRecords')
      .select('pageId')
      .where('collectionId', '=', collectionId)
      .execute();
    await executeTx(this.db, async (trx) => {
      for (const record of records) {
        await this.refreshRecordSearchText(record.pageId, trx);
      }
    });
  }

  private async refreshRecordSearchText(
    recordPageId: string,
    trx: KyselyTransaction,
  ) {
    const values = await trx
      .selectFrom('collectionValues as value')
      .innerJoin(
        'collectionProperties as property',
        'property.id',
        'value.propertyId',
      )
      .leftJoin(
        'collectionPropertyOptions as option',
        'option.id',
        'value.optionId',
      )
      .leftJoin('users as person', 'person.id', 'value.personUserId')
      .select([
        'property.name as propertyName',
        'value.valueType',
        'value.isSet',
        'value.textValue',
        'value.numberValue',
        'value.dateValue',
        'option.name as optionName',
        'person.name as personName',
        'person.email as personEmail',
      ])
      .where('value.recordPageId', '=', recordPageId)
      .where('property.archivedAt', 'is', null)
      .where('value.isSet', '=', true)
      .orderBy('property.position')
      .execute();
    const text = values
      .map((value) => {
        let display = '';
        if (value.valueType === 'text') display = value.textValue ?? '';
        else if (value.valueType === 'number')
          display = String(value.numberValue ?? '');
        else if (value.valueType === 'date')
          display = String(value.dateValue ?? '');
        else if (value.valueType === 'person') {
          display = value.personName ?? value.personEmail ?? '';
        } else display = value.optionName ?? '';
        return display ? `${value.propertyName}: ${display}` : '';
      })
      .filter(Boolean)
      .join('\n');
    await trx
      .updateTable('pages')
      .set({ collectionSearchText: text || null })
      .where('id', '=', recordPageId)
      .execute();
  }

  private async normalizeValue(
    property: CollectionProperty,
    input: unknown,
    trx: KyselyTransaction,
  ): Promise<string> {
    switch (property.type as CollectionPropertyType) {
      case 'text':
        if (typeof input !== 'string') {
          throw new BadRequestException('Text value must be a string');
        }
        return input;
      case 'number': {
        if (typeof input !== 'string' && typeof input !== 'number') {
          throw new BadRequestException(
            'Number value must be a decimal string',
          );
        }
        const value = String(input).trim();
        if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(value)) {
          throw new BadRequestException('Invalid decimal value');
        }
        return value;
      }
      case 'date': {
        if (typeof input !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(input)) {
          throw new BadRequestException('Date value must use YYYY-MM-DD');
        }
        const date = new Date(`${input}T00:00:00.000Z`);
        if (
          Number.isNaN(date.valueOf()) ||
          date.toISOString().slice(0, 10) !== input
        ) {
          throw new BadRequestException('Invalid calendar date');
        }
        return input;
      }
      case 'select':
      case 'status': {
        if (typeof input !== 'string') {
          throw new BadRequestException('Option value must be an option ID');
        }
        const option = await this.collections.findOption(input, trx);
        if (!option || option.archivedAt || option.propertyId !== property.id) {
          throw new BadRequestException(
            'Option does not belong to this property',
          );
        }
        return input;
      }
      case 'person': {
        if (typeof input !== 'string') {
          throw new BadRequestException('Person value must be a user ID');
        }
        const collection = await this.collections.findById(
          property.collectionId,
          trx,
        );
        const person = await trx
          .selectFrom('users')
          .select('id')
          .where('id', '=', input)
          .where('workspaceId', '=', collection?.workspaceId ?? '')
          .where('deletedAt', 'is', null)
          .where('deactivatedAt', 'is', null)
          .executeTakeFirst();
        if (!person) {
          throw new BadRequestException(
            'Person must be a current workspace user',
          );
        }
        return input;
      }
    }
  }

  private valueColumns(
    type: CollectionPropertyType,
    value: string | null,
    clear: boolean,
  ) {
    return {
      valueType: type,
      isSet: !clear,
      textValue: !clear && type === 'text' ? value : null,
      numberValue: !clear && type === 'number' ? value : null,
      dateValue: !clear && type === 'date' ? value : null,
      optionId:
        !clear && (type === 'select' || type === 'status') ? value : null,
      personUserId: !clear && type === 'person' ? value : null,
    };
  }

  private cellFromRow(row: CollectionValue): CollectionCellState {
    const revision = Number(row.revision);
    const type = row.valueType as CollectionPropertyType;
    if (!row.isSet) return { state: 'cleared', type, revision };
    let value: string;
    if (type === 'text') value = row.textValue ?? '';
    else if (type === 'number') value = String(row.numberValue);
    else if (type === 'date') {
      value =
        row.dateValue instanceof Date
          ? row.dateValue.toISOString().slice(0, 10)
          : String(row.dateValue);
    } else if (type === 'person') value = row.personUserId ?? '';
    else value = row.optionId ?? '';
    return { state: 'set', type, value, revision };
  }

  private definitionFromView(view: CollectionView): CollectionViewDefinitionV1 {
    const layout = (view.layoutConfig ?? {}) as Record<string, unknown>;
    return {
      definitionVersion: view.definitionVersion as 1,
      layout: 'table',
      visibleColumns: view.visibleColumns as unknown as FieldReference[],
      columnConfig:
        view.columnConfig as CollectionViewDefinitionV1['columnConfig'],
      filters:
        view.filterAst as unknown as CollectionViewDefinitionV1['filters'],
      sorts: view.sortAst as unknown as CollectionViewDefinitionV1['sorts'],
      summaries:
        (layout.summaries as CollectionViewDefinitionV1['summaries']) ?? [],
      ...(view.groupPropertyId
        ? {
            group: {
              kind: 'property' as const,
              propertyId: view.groupPropertyId,
            },
          }
        : {}),
      pageSize: Number(layout.pageSize ?? 50),
      ...(layout.creationDefaults
        ? {
            creationDefaults: layout.creationDefaults as Record<
              string,
              string | number | null
            >,
          }
        : {}),
      ...(layout.extensions
        ? { extensions: layout.extensions as Record<string, unknown> }
        : {}),
    };
  }

  private authorizedPagePredicate(userId: string) {
    return sql<boolean>`
      not exists (
        with recursive ancestors as (
          select id as ancestor_id, parent_page_id
          from pages
          where id = p.id
          union all
          select parent.id, parent.parent_page_id
          from pages parent
          join ancestors child on child.parent_page_id = parent.id
        )
        select 1
        from ancestors a
        join page_access pa on pa.page_id = a.ancestor_id
        left join page_permissions pp
          on pp.page_access_id = pa.id
          and (
            pp.user_id = ${userId}::uuid
            or pp.group_id in (
              select gu.group_id from group_users gu where gu.user_id = ${userId}::uuid
            )
          )
        where pp.id is null
      )
    `;
  }

  private matchesFilter(
    row: InternalRow,
    filter: CollectionViewDefinitionV1['filters'][number],
    propertyMap: ReadonlyMap<string, CollectionPropertyType>,
    optionLabels: ReadonlyMap<string, string>,
    personLabels: ReadonlyMap<string, string>,
  ): boolean {
    const component = this.fieldComponent(
      row,
      filter.field,
      propertyMap,
      optionLabels,
      personLabels,
    );
    const empty = component.nullBucket === 1;
    if (filter.operator === 'is_empty') return empty;
    if (filter.operator === 'is_not_empty') return !empty;
    if (empty) return false;
    const expected = String(filter.value ?? '');
    const actual = component.value ?? '';
    const type =
      filter.field.kind === 'title'
        ? 'text'
        : propertyMap.get(filter.field.propertyId);
    const comparison =
      type === 'number'
        ? this.compareDecimals(actual, expected)
        : actual.localeCompare(expected, 'en', {
            sensitivity: 'base',
            numeric: true,
          });
    switch (filter.operator) {
      case 'equals':
        return comparison === 0;
      case 'not_equals':
        return comparison !== 0;
      case 'contains':
        return actual
          .toLocaleLowerCase('en')
          .includes(expected.toLocaleLowerCase('en'));
      case 'starts_with':
        return actual
          .toLocaleLowerCase('en')
          .startsWith(expected.toLocaleLowerCase('en'));
      case 'greater_than':
        return comparison > 0;
      case 'greater_than_or_equal':
        return comparison >= 0;
      case 'less_than':
        return comparison < 0;
      case 'less_than_or_equal':
        return comparison <= 0;
      default:
        return false;
    }
  }

  private compareRows(
    left: InternalRow,
    right: InternalRow,
    sorts: CollectionViewDefinitionV1['sorts'],
    propertyMap: ReadonlyMap<string, CollectionPropertyType>,
    optionLabels: ReadonlyMap<string, string>,
    personLabels: ReadonlyMap<string, string>,
  ) {
    if (sorts.length === 0) {
      const position = left.position.localeCompare(right.position, 'en');
      return position || left.pageId.localeCompare(right.pageId, 'en');
    }
    for (const sort of sorts) {
      const a = this.fieldComponent(
        left,
        sort.field,
        propertyMap,
        optionLabels,
        personLabels,
      );
      const b = this.fieldComponent(
        right,
        sort.field,
        propertyMap,
        optionLabels,
        personLabels,
      );
      if (a.nullBucket !== b.nullBucket) return a.nullBucket - b.nullBucket;
      if (a.nullBucket === 1) continue;
      const type =
        sort.field.kind === 'title'
          ? 'text'
          : propertyMap.get(sort.field.propertyId);
      const comparison =
        type === 'number'
          ? this.compareDecimals(a.value ?? '0', b.value ?? '0')
          : (a.value ?? '').localeCompare(b.value ?? '', 'en', {
              sensitivity: 'base',
              numeric: true,
            });
      if (comparison !== 0)
        return sort.direction === 'asc' ? comparison : -comparison;
    }
    return left.pageId.localeCompare(right.pageId, 'en');
  }

  private sortTuple(
    row: InternalRow,
    sorts: CollectionViewDefinitionV1['sorts'],
    propertyMap: ReadonlyMap<string, CollectionPropertyType>,
    optionLabels: ReadonlyMap<string, string>,
    personLabels: ReadonlyMap<string, string>,
  ): SortComponent[] {
    if (sorts.length === 0) {
      return [{ nullBucket: 0, value: row.position }];
    }
    return sorts.map((sort) =>
      this.fieldComponent(
        row,
        sort.field,
        propertyMap,
        optionLabels,
        personLabels,
      ),
    );
  }

  private fieldComponent(
    row: InternalRow,
    field: FieldReference,
    _propertyMap: ReadonlyMap<string, CollectionPropertyType>,
    optionLabels: ReadonlyMap<string, string>,
    personLabels: ReadonlyMap<string, string>,
  ): SortComponent {
    if (field.kind === 'title') {
      return { nullBucket: 0, value: row.title };
    }
    const cell = row.values[field.propertyId];
    if (!cell || cell.state !== 'set') {
      return { nullBucket: 1, value: null };
    }
    if (cell.type === 'select' || cell.type === 'status') {
      return {
        nullBucket: 0,
        value: optionLabels.get(cell.value) ?? cell.value,
      };
    }
    if (cell.type === 'person') {
      return {
        nullBucket: 0,
        value: personLabels.get(cell.value) ?? cell.value,
      };
    }
    return { nullBucket: 0, value: cell.value };
  }

  private calculateSummaries(
    rows: InternalRow[],
    summaries: CollectionViewDefinitionV1['summaries'],
    propertyMap: ReadonlyMap<string, CollectionPropertyType>,
  ): CollectionSummaryResult[] {
    return summaries.map((summary) => {
      const states = rows.map((row) => {
        if (summary.field.kind === 'title') {
          return { filled: row.title.length > 0, value: row.title };
        }
        const cell = row.values[summary.field.propertyId];
        return {
          filled: cell?.state === 'set',
          value: cell?.state === 'set' ? cell.value : null,
        };
      });
      const filled = states.filter((state) => state.filled);
      let value: string | number | null;
      const propertyType =
        summary.field.kind === 'property'
          ? propertyMap.get(summary.field.propertyId)
          : undefined;
      if (summary.function === 'range' && propertyType === 'date') {
        const dates = filled
          .map((state) => state.value)
          .filter((date): date is string => date !== null)
          .sort();
        if (dates.length === 0) {
          value = null;
        } else {
          const milliseconds =
            Date.parse(`${dates.at(-1)!}T00:00:00Z`) -
            Date.parse(`${dates[0]}T00:00:00Z`);
          const days = Math.round(milliseconds / 86_400_000);
          value = `${days.toLocaleString()} ${days === 1 ? 'day' : 'days'}`;
        }
        return { field: summary.field, function: summary.function, value };
      }
      switch (summary.function) {
        case 'empty':
          value = states.length - filled.length;
          break;
        case 'filled':
          value = filled.length;
          break;
        case 'unique': {
          const uniqueValues =
            summary.field.kind === 'property' &&
            propertyMap.get(summary.field.propertyId) === 'number'
              ? filled.map((state) => {
                  try {
                    return new ExactDecimal(String(state.value)).toString();
                  } catch {
                    return String(state.value);
                  }
                })
              : filled.map((state) => state.value);
          value = new Set(uniqueValues).size;
          break;
        }
        case 'earliest':
        case 'latest': {
          const dates = filled
            .map((state) => state.value)
            .filter((date): date is string => date !== null)
            .sort();
          value =
            dates.length === 0
              ? null
              : summary.function === 'earliest'
                ? dates[0]
                : dates.at(-1)!;
          break;
        }
        default: {
          const numbers = filled
            .map((state) => {
              try {
                const number = new ExactDecimal(String(state.value));
                return number.isFinite() ? number : null;
              } catch {
                return null;
              }
            })
            .filter((number): number is Decimal => number !== null)
            .sort((left, right) => left.comparedTo(right));
          value = this.numericSummary(summary.function, numbers);
        }
      }
      return { field: summary.field, function: summary.function, value };
    });
  }

  private numericSummary(
    operation: CollectionSummaryFunction,
    numbers: Decimal[],
  ): string | number | null {
    if (numbers.length === 0) return null;
    const sum = numbers.reduce(
      (total, number) => total.plus(number),
      new ExactDecimal(0),
    );
    let result: Decimal;
    switch (operation) {
      case 'sum':
        result = sum;
        break;
      case 'average':
        result = sum.div(numbers.length);
        break;
      case 'min':
        result = numbers[0];
        break;
      case 'max':
        result = numbers.at(-1)!;
        break;
      case 'median': {
        const middle = Math.floor(numbers.length / 2);
        result =
          numbers.length % 2 === 0
            ? numbers[middle - 1].plus(numbers[middle]).div(2)
            : numbers[middle];
        break;
      }
      case 'range':
        result = numbers.at(-1)!.minus(numbers[0]);
        break;
      case 'stddev': {
        const mean = sum.div(numbers.length);
        const variance = numbers
          .reduce(
            (total, number) => total.plus(number.minus(mean).pow(2)),
            new ExactDecimal(0),
          )
          .div(numbers.length);
        result = variance.sqrt();
        break;
      }
      default:
        return null;
    }
    const text = result.toString();
    const numeric = Number(text);
    return Number.isFinite(numeric) &&
      new ExactDecimal(numeric.toString()).eq(result)
      ? numeric
      : text;
  }

  private groupResults(
    rows: InternalRow[],
    group: { kind: 'property'; propertyId: string },
    summaries: CollectionViewDefinitionV1['summaries'],
    propertyMap: ReadonlyMap<string, CollectionPropertyType>,
    optionLabels: ReadonlyMap<string, string>,
  ) {
    const grouped = new Map<string | null, InternalRow[]>();
    for (const row of rows) {
      const cell = row.values[group.propertyId];
      const key = cell?.state === 'set' ? cell.value : null;
      const bucket = grouped.get(key);
      if (bucket) bucket.push(row);
      else grouped.set(key, [row]);
    }
    return [...grouped.entries()].map(([key, groupRows]) => ({
      key,
      label: key === null ? 'Empty' : (optionLabels.get(key) ?? key),
      count: groupRows.length,
      summaries: this.calculateSummaries(groupRows, summaries, propertyMap),
    }));
  }

  private compareDecimals(left: string, right: string): number {
    const normalize = (raw: string) => {
      const trimmed = raw.trim();
      const negative = trimmed.startsWith('-');
      const unsigned = trimmed.replace(/^[+-]/, '');
      const [wholeRaw = '0', fractionRaw = ''] = unsigned.split('.');
      const whole = wholeRaw.replace(/^0+(?=\d)/, '') || '0';
      const fraction = fractionRaw.replace(/0+$/, '');
      const zero = whole === '0' && fraction.length === 0;
      return { negative: negative && !zero, whole, fraction };
    };
    const a = normalize(left);
    const b = normalize(right);
    if (a.negative !== b.negative) return a.negative ? -1 : 1;
    const sign = a.negative ? -1 : 1;
    if (a.whole.length !== b.whole.length) {
      return (a.whole.length < b.whole.length ? -1 : 1) * sign;
    }
    if (a.whole !== b.whole) return (a.whole < b.whole ? -1 : 1) * sign;
    const width = Math.max(a.fraction.length, b.fraction.length);
    const af = a.fraction.padEnd(width, '0');
    const bf = b.fraction.padEnd(width, '0');
    return af === bf ? 0 : (af < bf ? -1 : 1) * sign;
  }

  private encodeCursor(cursor: CollectionCursor): string {
    const body = Buffer.from(JSON.stringify(cursor)).toString('base64url');
    const signature = createHmac('sha256', this.cursorSecret())
      .update(body)
      .digest('base64url');
    return `${body}.${signature}`;
  }

  private decodeCursor(value: string): CollectionCursor {
    try {
      const [body, signature] = value.split('.');
      if (!body || !signature) throw new Error('Malformed cursor');
      const expected = createHmac('sha256', this.cursorSecret())
        .update(body)
        .digest('base64url');
      const providedBuffer = Buffer.from(signature);
      const expectedBuffer = Buffer.from(expected);
      if (
        providedBuffer.length !== expectedBuffer.length ||
        !timingSafeEqual(providedBuffer, expectedBuffer)
      ) {
        throw new Error('Invalid signature');
      }
      return JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    } catch {
      throw new BadRequestException({ code: 'COLLECTION_CURSOR_INVALID' });
    }
  }

  private cursorSecret() {
    return (
      this.environment.getAppSecret() ||
      'wrenlore-development-collections-cursor'
    );
  }

  private schemaConflict(
    collection: { schemaRevision: unknown },
    attempted: number,
  ) {
    return new ConflictException({
      code: 'COLLECTION_SCHEMA_CONFLICT',
      currentRevision: Number(collection.schemaRevision),
      attemptedRevision: attempted,
    });
  }

  private revisionConflict(code: string, current: unknown, attempted: unknown) {
    return new ConflictException({ code, current, attempted });
  }

  private propertySnapshot(property: CollectionProperty): JsonValue {
    return {
      id: property.id,
      name: property.name,
      type: property.type,
      position: property.position,
      config: property.config,
      revision: Number(property.revision),
    } as JsonValue;
  }

  private optionSnapshot(option: {
    id: string;
    name: string;
    color: string;
    position: string;
    statusGroup: string | null;
    revision: unknown;
  }): JsonValue {
    return {
      id: option.id,
      name: option.name,
      color: option.color,
      position: option.position,
      statusGroup: option.statusGroup,
      revision: Number(option.revision),
    };
  }

  private viewPropertyReferenceKinds(
    view: CollectionView,
    propertyId: string,
  ): string[] {
    const definition = this.definitionFromView(view);
    const isReference = (reference: FieldReference) =>
      reference.kind === 'property' && reference.propertyId === propertyId;
    const kinds: string[] = [];
    if (definition.visibleColumns.some(isReference)) {
      kinds.push('visibleColumn');
    }
    if (definition.filters.some((filter) => isReference(filter.field))) {
      kinds.push('filter');
    }
    if (definition.sorts.some((sort) => isReference(sort.field))) {
      kinds.push('sort');
    }
    if (definition.summaries.some((summary) => isReference(summary.field))) {
      kinds.push('summary');
    }
    if (definition.group && isReference(definition.group)) {
      kinds.push('group');
    }
    if (
      definition.creationDefaults &&
      Object.prototype.hasOwnProperty.call(definition.creationDefaults, propertyId)
    ) {
      kinds.push('creationDefault');
    }
    return kinds;
  }

  private async emitInvalidation(
    context: CollectionContext,
    reason: string,
    recordPageId?: string,
    detail?: Record<string, unknown>,
  ) {
    await this.ws.emitPageScopedEvent(
      context.collection.spaceId,
      context.page.id,
      {
        operation: 'collectionInvalidated',
        collectionId: context.collection.id,
        schemaRevision: Number(context.collection.schemaRevision),
        reason,
        recordPageId,
        ...detail,
      },
    );
  }
}

function parseCsv(input: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let value = '';
  let quoted = false;
  for (let index = 0; index < input.length; index += 1) {
    const character = input[index];
    if (quoted) {
      if (character === '"' && input[index + 1] === '"') {
        value += '"';
        index += 1;
      } else if (character === '"') {
        quoted = false;
      } else {
        value += character;
      }
    } else if (character === '"') {
      if (value.length > 0) {
        throw new BadRequestException('Malformed CSV quote');
      }
      quoted = true;
    } else if (character === ',') {
      row.push(value);
      value = '';
    } else if (character === '\n') {
      row.push(value.replace(/\r$/, ''));
      rows.push(row);
      row = [];
      value = '';
    } else {
      value += character;
    }
  }
  if (quoted) throw new BadRequestException('Unclosed CSV quote');
  if (value.length > 0 || row.length > 0) {
    row.push(value.replace(/\r$/, ''));
    rows.push(row);
  }
  return rows;
}

function stringifyCsv(rows: string[][]): string {
  return rows
    .map((row) =>
      row
        .map((value) => {
          const raw = String(value ?? '');
          const text = /^\s*[=+\-@]/.test(raw) ? "'" + raw : raw;
          return /[",\r\n]/.test(text)
            ? `"${text.replaceAll('"', '""')}"`
            : text;
        })
        .join(','),
    )
    .join('\r\n');
}

function safeFileName(value: string) {
  return (
    value
      .normalize('NFKD')
      .replace(/[^a-zA-Z0-9._-]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 100) || 'collection'
  );
}

function isUuid(value: string) {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
    value,
  );
}
