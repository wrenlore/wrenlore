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
} from './dto/collection.dto';
import {
  collectionFilterSchema,
  collectionSortSchema,
  CollectionCellState,
  CollectionPropertyType,
  CollectionQueryResult,
  CollectionResultRow,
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
      await trx
        .updateTable('pages')
        .set({ deletedAt: now, deletedById: user.id, updatedAt: now })
        .where('id', '=', current.pageId)
        .execute();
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
      await trx
        .updateTable('collections')
        .set({ archivedAt: null, updatedAt: new Date() })
        .where('id', '=', current.id)
        .execute();
      await trx
        .updateTable('pages')
        .set({ deletedAt: null, deletedById: null, updatedAt: new Date() })
        .where('id', '=', current.pageId)
        .execute();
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
    return this.getCollection(collection.id, user);
  }

  async createRecord(dto: CreateRecordDto, user: User) {
    const context = await this.loadContext(dto.collectionId, user, true);
    const result = await executeTx(this.db, async (trx) => {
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
          );
        }
      }

      await this.collections.appendEvent(
        {
          collectionId: collection.id,
          recordPageId: page.id,
          actorId: user.id,
          actorType: 'user',
          operation: 'record.created',
          committedRevision: 0,
          afterValue: { pageId: page.id, title: page.title ?? '' },
        },
        trx,
      );
      return { page, record };
    });

    this.pageService.notifyCreated(result.page);
    await this.audit.log({
      event: AuditEvent.COLLECTION_RECORD_CREATED,
      resourceType: AuditResource.COLLECTION,
      resourceId: dto.collectionId,
      spaceId: context.collection.spaceId,
      metadata: { recordPageId: result.page.id },
    });
    await this.emitInvalidation(context, 'record.created', result.page.id);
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
            title: page.title ?? '',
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
          beforeValue: { archivedAt: page.deletedAt.toISOString() },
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
      return { property, schemaRevision: updatedCollection.schemaRevision };
    });

    await this.audit.log({
      event: AuditEvent.COLLECTION_PROPERTY_CREATED,
      resourceType: AuditResource.COLLECTION,
      resourceId: dto.collectionId,
      spaceId: context.collection.spaceId,
      metadata: { propertyId: result.property.id, type: result.property.type },
    });
    await this.emitInvalidation(context, 'schema.changed');
    return {
      ...result.property,
      revision: Number(result.property.revision),
      schemaRevision: Number(result.schemaRevision),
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
      const collection = await this.collections.findById(
        current.collectionId,
        trx,
        true,
      );
      if (!collection) throw new NotFoundException('Collection not found');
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
    const views = await this.collections.listViews(property.collectionId);
    const dependentViews = views.filter((view) =>
      this.viewReferencesProperty(view, property.id),
    );
    if (dependentViews.length > 0) {
      throw new BadRequestException({
        code: 'COLLECTION_PROPERTY_IN_USE',
        propertyId: property.id,
        dependentViews: dependentViews.map((view) => ({
          id: view.id,
          name: view.name,
          revision: Number(view.revision),
        })),
      });
    }

    const now = new Date();
    const result = await executeTx(this.db, async (trx) => {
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
    if (property.type === 'select' && dto.statusGroup) {
      throw new BadRequestException(
        'Select options cannot have a status group',
      );
    }

    const result = await executeTx(this.db, async (trx) => {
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
    await this.emitInvalidation(context, 'schema.changed');
    return {
      ...result.updated,
      revision: Number(result.updated.revision),
      propertyRevision: Number(result.propertyRevision),
      schemaRevision: Number(result.schemaRevision),
    };
  }

  async setValue(dto: SetCollectionValueDto, user: User) {
    const context = await this.loadContext(dto.collectionId, user, true);
    const page = await this.pages.findById(dto.recordPageId);
    if (!page) throw new NotFoundException('Record page not found');
    await this.pageAccess.validateCanEdit(page, user);

    const cell = await executeTx(this.db, (trx) =>
      this.writeValueInTransaction(dto, user, trx),
    );
    await this.emitInvalidation(context, 'value.changed', dto.recordPageId, {
      propertyId: dto.propertyId,
      revision: cell.revision,
    });
    return cell;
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
      if (Number(record.titleRevision) !== dto.expectedRevision) {
        const currentPage = await this.pages.findById(dto.recordPageId, {
          trx,
        });
        throw new ConflictException({
          code: 'COLLECTION_TITLE_CONFLICT',
          current: {
            value: currentPage?.title ?? '',
            revision: Number(record.titleRevision),
          },
          attempted: { value: dto.title, revision: dto.expectedRevision },
        });
      }
      const currentPage = await this.pages.findById(dto.recordPageId, {
        trx,
        withLock: true,
      });
      if (!currentPage) throw new NotFoundException('Record page not found');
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
    const properties = await this.collections.listProperties(
      currentView.collectionId,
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

    const updated = await executeTx(this.db, async (trx) => {
      const view = await this.collections.findView(dto.viewId, trx, true);
      if (!view || view.archivedAt) {
        throw new NotFoundException('Collection view not found');
      }
      if (Number(view.revision) !== dto.expectedRevision) {
        throw this.revisionConflict('COLLECTION_VIEW_CONFLICT', view, dto);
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
      .execute();

    const pageIds = baseRows.map((row) => row.pageId);
    const values =
      pageIds.length === 0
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
    filtered.sort((left, right) =>
      this.compareRows(
        left,
        right,
        definition.sorts,
        propertyMap,
        optionLabels,
        personLabels,
      ),
    );

    const sortKey = JSON.stringify(definition.sorts);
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
        definition.sorts,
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
              definition.sorts,
              propertyMap,
              optionLabels,
              personLabels,
            ),
            pageId: last.pageId,
          })
        : null;

    const groups = definition.group
      ? this.groupCounts(filtered, definition.group, optionLabels)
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
      groups,
    };
  }

  async events(dto: CollectionEventsDto, user: User) {
    await this.loadContext(dto.collectionId, user, false);
    return this.collections.listEvents(dto.collectionId, dto.limit ?? 50);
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
  ): Promise<CollectionCellState> {
    const [record, property] = await Promise.all([
      this.collections.findRecord(
        dto.collectionId,
        dto.recordPageId,
        trx,
        true,
      ),
      this.collections.findProperty(dto.propertyId, trx, true),
    ]);
    if (!record) throw new NotFoundException('Record not found');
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
        actorType: 'user',
        operation: dto.clear ? 'value.cleared' : 'value.set',
        baseRevision: currentRevision,
        committedRevision: saved.revision,
        beforeValue: current ? (this.cellFromRow(current) as JsonValue) : null,
        afterValue: this.cellFromRow(saved) as JsonValue,
      },
      trx,
    );
    return this.cellFromRow(saved);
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

  private groupCounts(
    rows: InternalRow[],
    group: { kind: 'property'; propertyId: string },
    optionLabels: ReadonlyMap<string, string>,
  ) {
    const counts = new Map<string | null, number>();
    for (const row of rows) {
      const cell = row.values[group.propertyId];
      const key =
        cell?.state === 'set'
          ? (optionLabels.get(cell.value) ?? cell.value)
          : null;
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    return [...counts.entries()].map(([key, count]) => ({ key, count }));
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

  private viewReferencesProperty(view: CollectionView, propertyId: string) {
    const definition = this.definitionFromView(view);
    return [
      ...definition.visibleColumns,
      ...definition.filters.map((filter) => filter.field),
      ...definition.sorts.map((sort) => sort.field),
      ...(definition.group ? [definition.group] : []),
    ].some(
      (reference) =>
        reference.kind === 'property' && reference.propertyId === propertyId,
    );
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
