import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { CreatePageDto, ContentFormat } from '../dto/create-page.dto';
import { ContentOperation, UpdatePageDto } from '../dto/update-page.dto';
import { PageHistoryRepo } from '@wrenlore/db/repos/page/page-history.repo';
import { PageRepo } from '@wrenlore/db/repos/page/page.repo';
import { InstanceSettingRepo } from '@wrenlore/db/repos/instance-setting/instance-setting.repo';
import { PagePermissionRepo } from '@wrenlore/db/repos/page/page-permission.repo';
import { InsertablePage, Page, User } from '@wrenlore/db/types/entity.types';
import { PaginationOptions } from '@wrenlore/db/pagination/pagination-options';
import {
  CursorPaginationResult,
  executeWithCursorPagination,
} from '@wrenlore/db/pagination/cursor-pagination';
import { InjectKysely } from 'nestjs-kysely';
import { KyselyDB, KyselyTransaction } from '@wrenlore/db/types/kysely.types';
import { generateJitteredKeyBetween } from 'fractional-indexing-jittered';
import { MovePageDto } from '../dto/move-page.dto';
import { generateSlugId } from '../../../common/helpers';
import { getPageTitle } from '../../../common/helpers';
import { dbOrTx, executeTx } from '@wrenlore/db/utils';
import { AttachmentRepo } from '@wrenlore/db/repos/attachment/attachment.repo';
import { v7 as uuid7 } from 'uuid';
import {
  createYdocFromJson,
  getAttachmentIds,
  getProsemirrorContent,
  isAttachmentNode,
  removeMarkTypeFromDoc,
} from '../../../common/helpers/prosemirror/utils';
import {
  htmlToJson,
  jsonToNode,
  jsonToText,
} from 'src/collaboration/collaboration.util';
import {
  CopyPageMapEntry,
  ICopyPageAttachment,
} from '../dto/duplicate-page.dto';
import { Node as PMNode } from '@tiptap/pm/model';
import { StorageService } from '../../../integrations/storage/storage.service';
import { InjectQueue } from '@nestjs/bullmq';
import { Queue } from 'bullmq';
import { QueueJob, QueueName } from '../../../integrations/queue/constants';
import { EventName } from '../../../common/events/event.contants';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { CollaborationGateway } from '../../../collaboration/collaboration.gateway';
import { markdownToHtml } from '@wrenlore/editor-ext';
import { WatcherService } from '../../watcher/watcher.service';
import { sql } from 'kysely';
import {
  PageAccessLevel,
  PagePermissionRole,
} from '../../../common/helpers/types/permission';
import { PagePermissionMemberDto } from '../dto/page-permission.dto';
import { WsService } from '../../../ws/ws.service';

@Injectable()
export class PageService {
  private readonly logger = new Logger(PageService.name);

  constructor(
    private pageRepo: PageRepo,
    private pagePermissionRepo: PagePermissionRepo,
    private attachmentRepo: AttachmentRepo,
    @InjectKysely() private readonly db: KyselyDB,
    private readonly storageService: StorageService,
    @InjectQueue(QueueName.ATTACHMENT_QUEUE) private attachmentQueue: Queue,
    @InjectQueue(QueueName.AI_QUEUE) private aiQueue: Queue,
    @InjectQueue(QueueName.GENERAL_QUEUE) private generalQueue: Queue,
    private eventEmitter: EventEmitter2,
    private collaborationGateway: CollaborationGateway,
    private readonly watcherService: WatcherService,
    private readonly pageHistoryRepo: PageHistoryRepo,
    @Optional() private readonly wsService?: WsService,
    @Optional() private readonly settings?: InstanceSettingRepo,
  ) {}

  async findById(
    pageId: string,
    includeContent?: boolean,
    includeYdoc?: boolean,
    includeSpace?: boolean,
  ): Promise<Page> {
    return this.pageRepo.findById(pageId, {
      includeContent,
      includeYdoc,
      includeSpace,
    });
  }

  async create(
    userId: string,
    workspaceId: string,
    createPageDto: CreatePageDto,
    trx?: KyselyTransaction,
    kind: 'document' | 'collection' | 'collection_record' = 'document',
  ): Promise<Page> {
    let parentPageId = undefined;

    // check if parent page exists
    if (createPageDto.parentPageId) {
      const parentPage = await this.pageRepo.findById(
        createPageDto.parentPageId,
        { trx },
      );

      if (
        !parentPage ||
        parentPage.deletedAt ||
        parentPage.spaceId !== createPageDto.spaceId
      ) {
        throw new NotFoundException('Parent page not found');
      }
      if (kind === 'document' && parentPage.kind !== 'document') {
        throw new BadRequestException(
          'Documents cannot be created inside a Collection or record',
        );
      }
      if (kind === 'collection_record' && parentPage.kind !== 'collection') {
        throw new BadRequestException(
          'Collection records must belong to a Collection page',
        );
      }
      if (kind === 'collection' && parentPage.kind === 'collection_record') {
        throw new BadRequestException(
          'Collections cannot be created inside a record',
        );
      }

      parentPageId = parentPage.id;
    }

    let content = undefined;
    let textContent = undefined;
    let ydoc = undefined;

    if (createPageDto?.content && createPageDto?.format) {
      const prosemirrorJson = await this.parseProsemirrorContent(
        createPageDto.content,
        createPageDto.format,
      );

      content = prosemirrorJson;
      textContent = jsonToText(prosemirrorJson);
      ydoc = createYdocFromJson(prosemirrorJson);
    }

    const page = await this.pageRepo.insertPage(
      {
        slugId: generateSlugId(),
        title: createPageDto.title,
        position: await this.nextPagePosition(
          createPageDto.spaceId,
          parentPageId,
          trx,
        ),
        icon: createPageDto.icon,
        parentPageId: parentPageId,
        spaceId: createPageDto.spaceId,
        creatorId: userId,
        workspaceId: workspaceId,
        lastUpdatedById: userId,
        kind,
        content,
        textContent,
        ydoc,
      },
      trx,
    );

    if (!trx) this.notifyCreated(page);
    return page;
  }

  notifyCreated(page: Page) {
    this.generalQueue
      .add(QueueJob.ADD_PAGE_WATCHERS, {
        userIds: [page.creatorId],
        pageId: page.id,
        spaceId: page.spaceId,
        workspaceId: page.workspaceId,
      })
      .catch((err) =>
        this.logger.warn(`Failed to queue add-page-watchers: ${err.message}`),
      );
  }

  async nextPagePosition(
    spaceId: string,
    parentPageId?: string,
    trx?: KyselyTransaction,
  ) {
    let pagePosition: string;

    const lastPageQuery = dbOrTx(this.db, trx)
      .selectFrom('pages')
      .select(['position'])
      .where('spaceId', '=', spaceId)
      .where('deletedAt', 'is', null)
      .orderBy('position', (ob) => ob.collate('C').desc())
      .limit(1);

    if (parentPageId) {
      // check for children of this page
      const lastPage = await lastPageQuery
        .where('parentPageId', '=', parentPageId)
        .executeTakeFirst();

      if (!lastPage) {
        pagePosition = generateJitteredKeyBetween(null, null);
      } else {
        // if there is an existing page, we should get a position below it
        pagePosition = generateJitteredKeyBetween(lastPage.position, null);
      }
    } else {
      // for root page
      const lastPage = await lastPageQuery
        .where('parentPageId', 'is', null)
        .executeTakeFirst();

      // if no existing page, make this the first
      if (!lastPage) {
        pagePosition = generateJitteredKeyBetween(null, null); // we expect "a0"
      } else {
        // if there is an existing page, we should get a position below it
        pagePosition = generateJitteredKeyBetween(lastPage.position, null);
      }
    }

    return pagePosition;
  }

  async update(
    page: Page,
    updatePageDto: UpdatePageDto,
    user: User,
  ): Promise<Page & { titleRevision?: number }> {
    let collectionInvalidation:
      | { collectionId: string; titleRevision: number }
      | undefined;
    await executeTx(this.db, async (trx) => {
      const lockedRecord =
        page.kind === 'collection_record' && updatePageDto.title !== undefined
          ? await trx
              .selectFrom('collectionRecords')
              .select(['collectionId', 'titleRevision'])
              .where('pageId', '=', page.id)
              .forUpdate()
              .executeTakeFirst()
          : undefined;
      const current = await this.pageRepo.findById(page.id, {
        withLock: true,
        trx,
      });
      if (!current) throw new NotFoundException('Page not found');
      if (
        current.kind !== 'document' &&
        !(await this.settings?.isCollectionsEnabled(current.workspaceId))
      ) {
        throw new NotFoundException(
          'Collections is not enabled in this workspace',
        );
      }
      if (current.kind === 'collection_record' && current.deletedAt) {
        throw new NotFoundException('Collection record not found');
      }
      const recordTitleChanged =
        current.kind === 'collection_record' &&
        updatePageDto.title !== undefined &&
        updatePageDto.title !== current.title;
      if (recordTitleChanged) {
        if (!lockedRecord) {
          throw new NotFoundException('Collection record not found');
        }
        if (
          updatePageDto.expectedTitleRevision === undefined ||
          Number(lockedRecord.titleRevision) !==
            updatePageDto.expectedTitleRevision
        ) {
          throw new ConflictException({
            code: 'COLLECTION_TITLE_CONFLICT',
            current: {
              value: current.title ?? '',
              revision: Number(lockedRecord.titleRevision),
            },
            attempted: {
              value: updatePageDto.title,
              revision: updatePageDto.expectedTitleRevision,
            },
          });
        }
      }
      const contributorIds = [
        ...new Set([...(current.contributorIds ?? []), user.id]),
      ];
      await this.pageRepo.updatePage(
        {
          title: updatePageDto.title,
          icon: updatePageDto.icon,
          lastUpdatedById: user.id,
          updatedAt: new Date(),
          contributorIds,
        },
        page.id,
        trx,
      );
      if (recordTitleChanged && lockedRecord) {
        const record = await trx
          .updateTable('collectionRecords')
          .set({
            titleRevision: sql`title_revision + 1`,
            updatedAt: new Date(),
          })
          .where('pageId', '=', current.id)
          .where('titleRevision', '=', lockedRecord.titleRevision)
          .returning(['collectionId', 'titleRevision'])
          .executeTakeFirst();
        if (!record) {
          throw new ConflictException({ code: 'COLLECTION_TITLE_CONFLICT' });
        }
        await trx
          .insertInto('collectionEvents')
          .values({
            collectionId: record.collectionId,
            recordPageId: current.id,
            actorId: user.id,
            actorType: 'user',
            operation: 'title.updated',
            baseRevision: Number(lockedRecord.titleRevision),
            committedRevision: record.titleRevision,
            beforeValue: { value: current.title ?? '' },
            afterValue: { value: updatePageDto.title },
          })
          .execute();
        collectionInvalidation = {
          collectionId: record.collectionId,
          titleRevision: Number(record.titleRevision),
        };
      }
      if (
        (updatePageDto.title !== undefined &&
          updatePageDto.title !== current.title) ||
        (updatePageDto.icon !== undefined &&
          updatePageDto.icon !== current.icon)
      ) {
        await this.pageHistoryRepo.scheduleHistory(current, [user.id], trx);
      }
    });

    if (collectionInvalidation && this.wsService && page.parentPageId) {
      await this.wsService.emitPageScopedEvent(
        page.spaceId,
        page.parentPageId,
        {
          operation: 'collectionInvalidated',
          collectionId: collectionInvalidation.collectionId,
          recordPageId: page.id,
          reason: 'title.changed',
          titleRevision: collectionInvalidation.titleRevision,
        },
      );
    }

    this.generalQueue
      .add(QueueJob.ADD_PAGE_WATCHERS, {
        userIds: [user.id],
        pageId: page.id,
        spaceId: page.spaceId,
        workspaceId: page.workspaceId,
      })
      .catch((err) =>
        this.logger.warn(`Failed to queue add-page-watchers: ${err.message}`),
      );

    if (
      updatePageDto.content &&
      updatePageDto.operation &&
      updatePageDto.format
    ) {
      await this.updatePageContent(
        page.id,
        updatePageDto.content,
        updatePageDto.operation,
        updatePageDto.format,
        user,
      );
    }

    const updatedPage = await this.pageRepo.findById(page.id, {
      includeSpace: true,
      includeContent: true,
      includeCreator: true,
      includeLastUpdatedBy: true,
      includeContributors: true,
    });
    return collectionInvalidation
      ? {
          ...updatedPage,
          titleRevision: collectionInvalidation.titleRevision,
        }
      : updatedPage;
  }

  async updatePageContent(
    pageId: string,
    content: string | object,
    operation: ContentOperation,
    format: ContentFormat,
    user: User,
  ): Promise<void> {
    const prosemirrorJson = await this.parseProsemirrorContent(content, format);

    const documentName = `page.${pageId}`;
    await this.collaborationGateway.handleYjsEvent(
      'updatePageContent',
      documentName,
      { operation, prosemirrorJson, user },
    );
  }

  async getPagePermissionInfo(page: Page, userId: string) {
    const [pageAccess, accessLevel] = await Promise.all([
      this.pagePermissionRepo.findPageAccessByPageId(page.id),
      this.pagePermissionRepo.getUserPageAccessLevel(userId, page.id),
    ]);

    if (!pageAccess) {
      return {
        restricted: false,
        inherited: accessLevel.hasInheritedRestriction,
        canAccess: accessLevel.canAccess,
        canEdit: accessLevel.canEdit,
        members: [],
      };
    }

    const permissions =
      await this.pagePermissionRepo.getPagePermissionsPaginated(pageAccess.id, {
        limit: 100,
        query: undefined,
        adminView: false,
      });

    return {
      restricted: true,
      inherited: accessLevel.hasInheritedRestriction,
      canAccess: accessLevel.canAccess,
      canEdit: accessLevel.canEdit,
      members: permissions.items,
    };
  }

  async setPagePermissions(
    page: Page,
    authUser: User,
    members: PagePermissionMemberDto[],
  ) {
    const normalizedMembers = this.normalizePagePermissionMembers(
      members,
      authUser.id,
    );

    await executeTx(this.db, async (trx) => {
      let pageAccess = await this.pagePermissionRepo.findPageAccessByPageId(
        page.id,
        trx,
      );

      if (!pageAccess) {
        pageAccess = await this.pagePermissionRepo.insertPageAccess(
          {
            pageId: page.id,
            workspaceId: page.workspaceId,
            spaceId: page.spaceId,
            accessLevel: PageAccessLevel.RESTRICTED,
            creatorId: authUser.id,
          },
          trx,
        );
      }

      await trx
        .deleteFrom('pagePermissions')
        .where('pageAccessId', '=', pageAccess.id)
        .execute();

      await this.pagePermissionRepo.insertPagePermissions(
        normalizedMembers.map((member) => ({
          pageAccessId: pageAccess.id,
          userId: member.type === 'user' ? member.id : null,
          groupId: member.type === 'group' ? member.id : null,
          role: member.role,
          addedById: authUser.id,
        })),
        trx,
      );
    });

    return this.getPagePermissionInfo(page, authUser.id);
  }

  async clearPagePermissions(page: Page, userId: string) {
    await this.pagePermissionRepo.deletePageAccess(page.id);
    return this.getPagePermissionInfo(page, userId);
  }

  async getSidebarPages(
    spaceId: string,
    pagination: PaginationOptions,
    pageId?: string,
    userId?: string,
    spaceCanEdit?: boolean,
    spaceCanRead = true,
  ): Promise<CursorPaginationResult<Partial<Page> & { hasChildren: boolean }>> {
    let query = this.db
      .selectFrom('pages')
      .select([
        'id',
        'slugId',
        'title',
        'icon',
        'position',
        'parentPageId',
        'spaceId',
        'creatorId',
        'deletedAt',
        'kind',
      ])
      .select((eb) => this.pageRepo.withHasChildren(eb))
      .where('deletedAt', 'is', null)
      .where('kind', '!=', 'collection_record')
      .where('spaceId', '=', spaceId);

    if (pageId) {
      query = query.where('parentPageId', '=', pageId);
    } else {
      query = query.where('parentPageId', 'is', null);
    }

    const result = await executeWithCursorPagination(query, {
      perPage: 200,
      cursor: pagination.cursor,
      beforeCursor: pagination.beforeCursor,
      fields: [
        {
          expression: 'position',
          direction: 'asc',
          orderModifier: (ob) => ob.collate('C').asc(),
        },
        { expression: 'id', direction: 'asc' },
      ],
      parseCursor: (cursor) => ({
        position: cursor.position,
        id: cursor.id,
      }),
    });

    if (userId && result.items.length > 0) {
      const hasRestrictions =
        await this.pagePermissionRepo.hasRestrictedPagesInSpace(spaceId);

      if (!hasRestrictions) {
        result.items = spaceCanRead
          ? result.items.map((p: any) => ({
              ...p,
              canEdit: spaceCanEdit ?? true,
            }))
          : [];
      } else {
        const pageIds = result.items.map((p: any) => p.id);

        const accessiblePages =
          await this.pagePermissionRepo.filterAccessiblePageIdsWithPermissions(
            pageIds,
            userId,
          );

        const permissionMap = new Map(accessiblePages.map((p) => [p.id, p]));

        result.items = result.items
          .filter((p: any) => {
            const permission = permissionMap.get(p.id);
            return Boolean(
              permission && (spaceCanRead || permission.hasAnyRestriction),
            );
          })
          .map((p: any) => {
            const permission = permissionMap.get(p.id);
            return {
              ...p,
              canEdit: permission?.hasAnyRestriction
                ? permission.canEdit
                : (spaceCanEdit ?? true),
            };
          });

        const pagesWithChildren = result.items.filter(
          (p: any) => p.hasChildren,
        );
        if (pagesWithChildren.length > 0) {
          const parentIds = pagesWithChildren.map((p: any) => p.id);
          const parentsWithAccessibleChildren =
            await this.pagePermissionRepo.getParentIdsWithAccessibleChildren(
              parentIds,
              userId,
            );
          const hasAccessibleChildrenSet = new Set(
            parentsWithAccessibleChildren,
          );

          result.items = result.items.map((p: any) => ({
            ...p,
            hasChildren: p.hasChildren && hasAccessibleChildrenSet.has(p.id),
          }));
        }
      }
    }

    return result;
  }

  private normalizePagePermissionMembers(
    members: PagePermissionMemberDto[],
    authUserId: string,
  ): PagePermissionMemberDto[] {
    const byKey = new Map<string, PagePermissionMemberDto>();
    for (const member of members) {
      byKey.set(`${member.type}:${member.id}`, member);
    }

    byKey.set(`user:${authUserId}`, {
      id: authUserId,
      type: 'user',
      role: PagePermissionRole.WRITER,
    });

    const normalized = [...byKey.values()];
    if (
      !normalized.some((member) => member.role === PagePermissionRole.WRITER)
    ) {
      throw new BadRequestException('At least one writer is required');
    }

    return normalized;
  }

  async movePageToSpace(rootPage: Page, spaceId: string, userId: string) {
    if (rootPage.kind !== 'document') {
      throw new BadRequestException(
        'Collections and Collection records cannot move between spaces',
      );
    }
    let childPageIds: string[] = [];

    const allPages = await this.pageRepo.getPageAndDescendants(rootPage.id, {
      includeContent: false,
    });
    if (allPages.some((page) => page.kind !== 'document')) {
      throw new BadRequestException(
        'Use Collection export/import before moving a structured subtree',
      );
    }

    // Filter to only accessible pages while maintaining tree integrity
    const accessiblePages = await this.filterAccessibleTreePages(
      allPages,
      rootPage.id,
      userId,
      rootPage.spaceId,
    );
    const accessibleIds = new Set(accessiblePages.map((p) => p.id));

    // Find inaccessible pages whose parent is being moved - these need to be orphaned
    const pagesToOrphan = allPages.filter(
      (p) =>
        !accessibleIds.has(p.id) &&
        p.parentPageId &&
        accessibleIds.has(p.parentPageId),
    );

    await executeTx(this.db, async (trx) => {
      // Orphan inaccessible child pages (make them root pages in original space)
      for (const page of pagesToOrphan) {
        const orphanPosition = await this.nextPagePosition(
          rootPage.spaceId,
          null,
        );
        await this.pageRepo.updatePage(
          { parentPageId: null, position: orphanPosition },
          page.id,
          trx,
        );
      }

      // Update root page
      const nextPosition = await this.nextPagePosition(spaceId);
      await this.pageRepo.updatePage(
        { spaceId, parentPageId: null, position: nextPosition },
        rootPage.id,
        trx,
      );

      const pageIdsToMove = accessiblePages.map((p) => p.id);

      childPageIds = pageIdsToMove.filter((id) => id !== rootPage.id);

      if (pageIdsToMove.length > 1) {
        // Update sub pages (all accessible pages except root)
        await this.pageRepo.updatePages({ spaceId }, childPageIds, trx);
      }

      if (pageIdsToMove.length > 0) {
        // Clear page-level permissions - moved pages inherit destination space permissions
        // (page_permissions cascade deletes via foreign key)
        await trx
          .deleteFrom('pageAccess')
          .where('pageId', 'in', pageIdsToMove)
          .execute();

        // update spaceId in shares
        await trx
          .updateTable('shares')
          .set({ spaceId: spaceId })
          .where('pageId', 'in', pageIdsToMove)
          .execute();

        // Update comments
        await trx
          .updateTable('comments')
          .set({ spaceId: spaceId })
          .where('pageId', 'in', pageIdsToMove)
          .execute();

        // Update attachments
        await this.attachmentRepo.updateAttachmentsByPageId(
          { spaceId },
          pageIdsToMove,
          trx,
        );

        // Update watchers and remove those without access to new space
        await this.watcherService.movePageWatchersToSpace(
          pageIdsToMove,
          spaceId,
          {
            trx,
          },
        );

        await this.aiQueue.add(QueueJob.PAGE_MOVED_TO_SPACE, {
          pageId: pageIdsToMove,
          workspaceId: rootPage.workspaceId,
        });
      }
    });

    return { childPageIds };
  }

  async duplicatePage(
    rootPage: Page,
    targetSpaceId: string | undefined,
    authUser: User,
  ) {
    if (rootPage.kind !== 'document') {
      throw new BadRequestException(
        'Use Collection export/import to duplicate structured records',
      );
    }
    const spaceId = targetSpaceId || rootPage.spaceId;
    const isDuplicateInSameSpace =
      !targetSpaceId || targetSpaceId === rootPage.spaceId;

    let nextPosition: string;

    if (isDuplicateInSameSpace) {
      // For duplicate in same space, position right after the original page
      nextPosition = generateJitteredKeyBetween(rootPage.position, null);
    } else {
      // For copy to different space, position at the end
      nextPosition = await this.nextPagePosition(spaceId);
    }

    const allPages = await this.pageRepo.getPageAndDescendants(rootPage.id, {
      includeContent: true,
    });
    if (allPages.some((page) => page.kind !== 'document')) {
      throw new BadRequestException(
        'Use Collection export/import to duplicate structured records',
      );
    }

    // Filter to only accessible pages while maintaining tree integrity
    const pages = await this.filterAccessibleTreePages(
      allPages,
      rootPage.id,
      authUser.id,
      rootPage.spaceId,
    );

    const pageMap = new Map<string, CopyPageMapEntry>();
    pages.forEach((page) => {
      pageMap.set(page.id, {
        newPageId: uuid7(),
        newSlugId: generateSlugId(),
        oldSlugId: page.slugId,
      });
    });

    const attachmentMap = new Map<string, ICopyPageAttachment>();

    const insertablePages: InsertablePage[] = await Promise.all(
      pages.map(async (page) => {
        const pageContent = getProsemirrorContent(page.content);
        const pageFromMap = pageMap.get(page.id);

        const doc = jsonToNode(pageContent);
        const prosemirrorDoc = removeMarkTypeFromDoc(doc, 'comment');

        const attachmentIds = getAttachmentIds(prosemirrorDoc.toJSON());

        if (attachmentIds.length > 0) {
          attachmentIds.forEach((attachmentId: string) => {
            const newPageId = pageFromMap.newPageId;
            const newAttachmentId = uuid7();
            attachmentMap.set(attachmentId, {
              newPageId: newPageId,
              oldPageId: page.id,
              oldAttachmentId: attachmentId,
              newAttachmentId: newAttachmentId,
            });

            prosemirrorDoc.descendants((node: PMNode) => {
              if (isAttachmentNode(node.type.name)) {
                if (node.attrs.attachmentId === attachmentId) {
                  //@ts-ignore
                  node.attrs.attachmentId = newAttachmentId;

                  if (node.attrs.src) {
                    //@ts-ignore
                    node.attrs.src = node.attrs.src.replace(
                      attachmentId,
                      newAttachmentId,
                    );
                  }
                  if (node.attrs.src) {
                    //@ts-ignore
                    node.attrs.src = node.attrs.src.replace(
                      attachmentId,
                      newAttachmentId,
                    );
                  }
                }
              }
            });
          });
        }

        // Update internal page links in mention nodes
        prosemirrorDoc.descendants((node: PMNode) => {
          if (
            node.type.name === 'mention' &&
            node.attrs.entityType === 'page'
          ) {
            const referencedPageId = node.attrs.entityId;

            // Check if the referenced page is within the pages being copied
            if (referencedPageId && pageMap.has(referencedPageId)) {
              const mappedPage = pageMap.get(referencedPageId);
              //@ts-ignore
              node.attrs.entityId = mappedPage.newPageId;
              //@ts-ignore
              node.attrs.slugId = mappedPage.newSlugId;
            }
          }
        });

        const prosemirrorJson = prosemirrorDoc.toJSON();

        // Add "Copy of " prefix to the root page title only for duplicates in same space
        let title = page.title;
        if (isDuplicateInSameSpace && page.id === rootPage.id) {
          const originalTitle = getPageTitle(page.title);
          title = `Copy of ${originalTitle}`;
        }

        return {
          id: pageFromMap.newPageId,
          slugId: pageFromMap.newSlugId,
          title: title,
          icon: page.icon,
          content: prosemirrorJson,
          textContent: jsonToText(prosemirrorJson),
          ydoc: createYdocFromJson(prosemirrorJson),
          position: page.id === rootPage.id ? nextPosition : page.position,
          spaceId: spaceId,
          workspaceId: page.workspaceId,
          creatorId: authUser.id,
          lastUpdatedById: authUser.id,
          parentPageId:
            page.id === rootPage.id
              ? isDuplicateInSameSpace
                ? rootPage.parentPageId
                : null
              : page.parentPageId
                ? pageMap.get(page.parentPageId)?.newPageId
                : null,
        };
      }),
    );

    await this.db.insertInto('pages').values(insertablePages).execute();

    const insertedPageIds = insertablePages.map((page) => page.id);
    this.eventEmitter.emit(EventName.PAGE_CREATED, {
      pageIds: insertedPageIds,
      workspaceId: authUser.workspaceId,
    });

    //TODO: best to handle this in a queue
    const attachmentsIds = Array.from(attachmentMap.keys());
    if (attachmentsIds.length > 0) {
      const attachments = await this.db
        .selectFrom('attachments')
        .selectAll()
        .where('id', 'in', attachmentsIds)
        .where('workspaceId', '=', rootPage.workspaceId)
        .execute();

      for (const attachment of attachments) {
        try {
          const pageAttachment = attachmentMap.get(attachment.id);

          // make sure the copied attachment belongs to the page it was copied from
          if (attachment.pageId !== pageAttachment.oldPageId) {
            continue;
          }

          const newAttachmentId = pageAttachment.newAttachmentId;

          const newPageId = pageAttachment.newPageId;

          const newPathFile = attachment.filePath.replace(
            attachment.id,
            newAttachmentId,
          );

          try {
            await this.storageService.copy(attachment.filePath, newPathFile);

            await this.db
              .insertInto('attachments')
              .values({
                id: newAttachmentId,
                type: attachment.type,
                filePath: newPathFile,
                fileName: attachment.fileName,
                fileSize: attachment.fileSize,
                mimeType: attachment.mimeType,
                fileExt: attachment.fileExt,
                creatorId: attachment.creatorId,
                workspaceId: attachment.workspaceId,
                pageId: newPageId,
                spaceId: spaceId,
              })
              .execute();
          } catch (err) {
            this.logger.error(
              `Duplicate page: failed to copy attachment ${attachment.id}`,
              err,
            );
            // Continue with other attachments even if one fails
          }
        } catch (err) {
          this.logger.error(err);
        }
      }
    }

    const newPageId = pageMap.get(rootPage.id).newPageId;
    const duplicatedPage = await this.pageRepo.findById(newPageId, {
      includeSpace: true,
    });

    const hasChildren = pages.length > 1;
    const childPageIds = insertedPageIds.filter((id) => id !== newPageId);

    return {
      ...duplicatedPage,
      hasChildren,
      childPageIds,
    };
  }

  async movePage(dto: MovePageDto, movedPage: Page) {
    if (movedPage.kind === 'collection_record') {
      throw new BadRequestException(
        'Collection records cannot be moved outside their source Collection',
      );
    }
    // validate position value by attempting to generate a key
    try {
      generateJitteredKeyBetween(dto.position, null);
    } catch (err) {
      throw new BadRequestException('Invalid move position');
    }

    let parentPageId = null;
    if (movedPage.parentPageId === dto.parentPageId) {
      parentPageId = undefined;
    } else {
      // changing the page's parent
      if (dto.parentPageId) {
        const parentPage = await this.pageRepo.findById(dto.parentPageId);
        if (
          !parentPage ||
          parentPage.deletedAt ||
          parentPage.spaceId !== movedPage.spaceId
        ) {
          throw new NotFoundException('Parent page not found');
        }
        if (
          parentPage.kind === 'collection_record' ||
          (movedPage.kind === 'document' && parentPage.kind !== 'document')
        ) {
          throw new BadRequestException(
            'Pages cannot be moved inside a Collection record structure',
          );
        }
        parentPageId = parentPage.id;
      }
    }

    await this.pageRepo.updatePage(
      {
        position: dto.position,
        parentPageId: parentPageId,
      },
      dto.pageId,
    );
  }

  async getPageBreadCrumbs(childPageId: string) {
    const ancestors = await this.db
      .withRecursive('page_ancestors', (db) =>
        db
          .selectFrom('pages')
          .select([
            'id',
            'slugId',
            'title',
            'icon',
            'position',
            'parentPageId',
            'spaceId',
            'deletedAt',
          ])
          .where('id', '=', childPageId)
          .where('deletedAt', 'is', null)
          .unionAll((exp) =>
            exp
              .selectFrom('pages as p')
              .select([
                'p.id',
                'p.slugId',
                'p.title',
                'p.icon',
                'p.position',
                'p.parentPageId',
                'p.spaceId',
                'p.deletedAt',
              ])
              .innerJoin('page_ancestors as pa', 'pa.parentPageId', 'p.id')
              .where('p.deletedAt', 'is', null),
          ),
      )
      .selectFrom('page_ancestors')
      .selectAll('page_ancestors')
      .select((eb) =>
        eb
          .exists(
            eb
              .selectFrom('pages as child')
              .select(sql`1`.as('one'))
              .whereRef('child.parentPageId', '=', 'page_ancestors.id')
              .where('child.deletedAt', 'is', null)
              .where('child.kind', '!=', 'collection_record'),
          )
          .as('hasChildren'),
      )
      .execute();

    return ancestors.reverse();
  }

  async getRecentSpacePages(
    spaceId: string,
    userId: string,
    pagination: PaginationOptions,
  ): Promise<CursorPaginationResult<Page>> {
    const result = await this.pageRepo.getRecentPagesInSpace(
      spaceId,
      pagination,
    );

    if (result.items.length > 0) {
      const pageIds = result.items.map((p) => p.id);
      const accessibleIds =
        await this.pagePermissionRepo.filterAccessiblePageIds({
          pageIds,
          userId,
          spaceId,
        });
      const accessibleSet = new Set(accessibleIds);
      result.items = result.items.filter((p) => accessibleSet.has(p.id));
    }

    return result;
  }

  async getRecentPages(
    userId: string,
    pagination: PaginationOptions,
  ): Promise<CursorPaginationResult<Page>> {
    const result = await this.pageRepo.getRecentPages(userId, pagination);

    if (result.items.length > 0) {
      const pageIds = result.items.map((p) => p.id);
      const accessibleIds =
        await this.pagePermissionRepo.filterAccessiblePageIds({
          pageIds,
          userId,
        });
      const accessibleSet = new Set(accessibleIds);
      result.items = result.items.filter((p) => accessibleSet.has(p.id));
    }

    return result;
  }

  async restorePage(
    page: Page,
    userId: string,
    workspaceId: string,
  ): Promise<void> {
    if (page.kind === 'document') {
      await this.pageRepo.restorePage(page.id, workspaceId);
      return;
    }

    const restored = await executeTx(this.db, async (trx) => {
      if (page.kind === 'collection') {
        const collection = await trx
          .selectFrom('collections')
          .select(['id', 'schemaRevision', 'archivedAt'])
          .where('pageId', '=', page.id)
          .forUpdate()
          .executeTakeFirst();
        if (!collection || !collection.archivedAt) {
          throw new BadRequestException(
            'Collection restore state is inconsistent',
          );
        }
        await trx
          .updateTable('collections')
          .set({ archivedAt: null, updatedAt: new Date() })
          .where('id', '=', collection.id)
          .execute();
        const restoredPages = await trx
          .withRecursive('descendants', (db) =>
            db
              .selectFrom('pages')
              .select('id')
              .where('id', '=', page.id)
              .unionAll((exp) =>
                exp
                  .selectFrom('pages as child')
                  .innerJoin(
                    'descendants as parent',
                    'child.parentPageId',
                    'parent.id',
                  )
                  .select('child.id'),
              ),
          )
          .updateTable('pages')
          .set({ deletedAt: null, deletedById: null, updatedAt: new Date() })
          .where('id', 'in', (eb) => eb.selectFrom('descendants').select('id'))
          .where('deletedAt', '=', collection.archivedAt)
          .returning('id')
          .execute();
        await trx
          .insertInto('collectionEvents')
          .values({
            collectionId: collection.id,
            actorId: userId,
            actorType: 'user',
            operation: 'collection.restored',
            baseRevision: collection.schemaRevision,
            committedRevision: collection.schemaRevision,
            beforeValue: { archivedAt: collection.archivedAt.toISOString() },
            afterValue: { archivedAt: null },
          })
          .execute();
        return {
          collectionId: collection.id,
          targetPageId: page.id,
          recordPageId: undefined,
          reason: 'collection.restored',
          restoredPageIds: restoredPages.map((restoredPage) => restoredPage.id),
        };
      }

      const record = await trx
        .selectFrom('collectionRecords')
        .select(['collectionId', 'pageId'])
        .where('pageId', '=', page.id)
        .forUpdate()
        .executeTakeFirst();
      const currentPage = await this.pageRepo.findById(page.id, {
        trx,
        withLock: true,
      });
      if (
        !record ||
        !currentPage ||
        !currentPage.deletedAt ||
        currentPage.kind !== 'collection_record'
      ) {
        throw new BadRequestException('Record restore state is inconsistent');
      }
      const collectionPage = await trx
        .selectFrom('collections')
        .select('pageId')
        .where('id', '=', record.collectionId)
        .where('archivedAt', 'is', null)
        .executeTakeFirst();
      if (!collectionPage) {
        throw new BadRequestException(
          'Restore the parent Collection before its records',
        );
      }
      await trx
        .updateTable('pages')
        .set({ deletedAt: null, deletedById: null, updatedAt: new Date() })
        .where('id', '=', page.id)
        .execute();
      await trx
        .insertInto('collectionEvents')
        .values({
          collectionId: record.collectionId,
          recordPageId: page.id,
          actorId: userId,
          actorType: 'user',
          operation: 'record.restored',
          beforeValue: { archivedAt: currentPage.deletedAt.toISOString() },
          afterValue: { archivedAt: null },
        })
        .execute();
      return {
        collectionId: record.collectionId,
        targetPageId: collectionPage.pageId,
        recordPageId: page.id,
        reason: 'record.restored',
        restoredPageIds: [page.id],
      };
    });

    this.eventEmitter.emit(EventName.PAGE_RESTORED, {
      pageIds: restored.restoredPageIds,
      workspaceId,
    });
    if (this.wsService) {
      await this.wsService.emitPageScopedEvent(
        page.spaceId,
        restored.targetPageId,
        {
          operation: 'collectionInvalidated',
          collectionId: restored.collectionId,
          recordPageId: restored.recordPageId,
          reason: restored.reason,
        },
      );
    }
  }

  async getDeletedSpacePages(
    spaceId: string,
    userId: string,
    pagination: PaginationOptions,
  ): Promise<CursorPaginationResult<Page>> {
    const result = await this.pageRepo.getDeletedPagesInSpace(
      spaceId,
      pagination,
    );

    if (result.items.length > 0) {
      const pageIds = result.items.map((p) => p.id);
      const accessibleIds =
        await this.pagePermissionRepo.filterAccessiblePageIds({
          pageIds,
          userId,
          spaceId,
        });
      const accessibleSet = new Set(accessibleIds);
      result.items = result.items.filter((p) => accessibleSet.has(p.id));
    }

    return result;
  }

  async forceDelete(pageId: string, workspaceId: string): Promise<void> {
    const rootPage = await this.pageRepo.findById(pageId);
    if (rootPage && rootPage.kind !== 'document') {
      throw new BadRequestException(
        'Structured pages require an explicit Collection retention operation',
      );
    }

    const descendants = await this.getPageSubtree(pageId);
    if (descendants.some((page) => page.kind !== 'document')) {
      throw new BadRequestException(
        'Structured pages require an explicit Collection retention operation',
      );
    }

    const pageIds = descendants.map((d) => d.id);

    // Queue attachment deletion for all pages with unique job IDs to prevent duplicates
    for (const id of pageIds) {
      await this.attachmentQueue.add(
        QueueJob.DELETE_PAGE_ATTACHMENTS,
        {
          pageId: id,
        },
        {
          jobId: `delete-page-attachments-${id}`,
          attempts: 3,
          backoff: {
            type: 'exponential',
            delay: 5000,
          },
        },
      );
    }

    if (pageIds.length > 0) {
      await this.db.deleteFrom('pages').where('id', 'in', pageIds).execute();
      this.eventEmitter.emit(EventName.PAGE_DELETED, {
        pageIds: pageIds,
        workspaceId,
      });
    }
  }

  private async getPageSubtree(pageId: string) {
    return this.db
      .withRecursive('page_descendants', (db) =>
        db
          .selectFrom('pages')
          .select(['id', 'kind'])
          .where('id', '=', pageId)
          .unionAll((exp) =>
            exp
              .selectFrom('pages as p')
              .select(['p.id', 'p.kind'])
              .innerJoin('page_descendants as pd', 'pd.id', 'p.parentPageId'),
          ),
      )
      .selectFrom('page_descendants')
      .selectAll()
      .execute();
  }

  async removePage(
    pageId: string,
    userId: string,
    workspaceId: string,
  ): Promise<void> {
    const page = await this.pageRepo.findById(pageId);
    if (page?.kind !== 'document') {
      throw new BadRequestException(
        'Use the Collection archive action for structured pages',
      );
    }
    const subtree = await this.getPageSubtree(pageId);
    if (subtree.some((descendant) => descendant.kind !== 'document')) {
      throw new BadRequestException(
        'Use Collection archive before deleting a document containing structured pages',
      );
    }
    await this.pageRepo.removePage(pageId, userId, workspaceId);
  }

  private async parseProsemirrorContent(
    content: string | object,
    format: ContentFormat,
  ): Promise<any> {
    let prosemirrorJson: any;

    switch (format) {
      case 'markdown': {
        const html = await markdownToHtml(content as string);
        prosemirrorJson = htmlToJson(html as string);
        break;
      }
      case 'html': {
        prosemirrorJson = htmlToJson(content as string);
        break;
      }
      case 'json':
      default: {
        prosemirrorJson = content;
        break;
      }
    }

    try {
      jsonToNode(prosemirrorJson);
    } catch (err) {
      throw new BadRequestException('Invalid content format');
    }

    return prosemirrorJson;
  }

  /**
   * Filters a list of pages to only those accessible to the user while maintaining tree integrity.
   * A page is included only if:
   * 1. The user has access to it
   * 2. Its parent is also included (or it's the root page)
   * This ensures that if a middle page is inaccessible, its entire subtree is excluded.
   */
  private async filterAccessibleTreePages<
    T extends { id: string; parentPageId: string | null },
  >(
    pages: T[],
    rootPageId: string,
    userId: string,
    spaceId?: string,
  ): Promise<T[]> {
    if (pages.length === 0) return [];

    const pageIds = pages.map((p) => p.id);
    const accessibleIds = await this.pagePermissionRepo.filterAccessiblePageIds(
      {
        pageIds,
        userId,
        spaceId,
      },
    );
    const accessibleSet = new Set(accessibleIds);

    // Prune: include a page only if it's accessible AND its parent chain to root is included
    const includedIds = new Set<string>();

    // Process pages in a way that ensures parents are processed before children
    // We do this by iterating until no more pages can be added
    let changed = true;
    while (changed) {
      changed = false;
      for (const page of pages) {
        if (includedIds.has(page.id)) continue;
        if (!accessibleSet.has(page.id)) continue;

        // Root page: include if accessible
        if (page.id === rootPageId) {
          includedIds.add(page.id);
          changed = true;
          continue;
        }

        // Non-root: include if parent is already included
        if (page.parentPageId && includedIds.has(page.parentPageId)) {
          includedIds.add(page.id);
          changed = true;
        }
      }
    }

    return pages.filter((p) => includedIds.has(p.id));
  }
}
