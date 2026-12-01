import {
  Body,
  Controller,
  ForbiddenException,
  HttpCode,
  HttpStatus,
  Inject,
  Post,
  UseGuards,
} from '@nestjs/common';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { InstanceSettingRepo } from '@wrenlore/db/repos/instance-setting/instance-setting.repo';
import { CollectionsEnabledGuard } from './guards/collections-enabled.guard';
import { CollectionService } from './collection.service';
import {
  ArchiveCollectionDto,
  ArchiveOptionDto,
  ArchivePropertyDto,
  ArchiveRecordDto,
  CollectionEventsDto,
  CollectionIdDto,
  CollectionPageDto,
  CollectionsSettingDto,
  CollectionCsvPreviewDto,
  CollectionImportCommitDto,
  CollectionCanonicalPreviewDto,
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
import { AuthUser } from '../../common/decorators/auth-user.decorator';
import { AuthWorkspace } from '../../common/decorators/auth-workspace.decorator';
import type { User, Workspace } from '@wrenlore/db/types/entity.types';
import WorkspaceAbilityFactory from '../casl/abilities/workspace-ability.factory';
import {
  WorkspaceCaslAction,
  WorkspaceCaslSubject,
} from '../casl/interfaces/workspace-ability.type';
import {
  AUDIT_SERVICE,
  IAuditService,
} from '../../integrations/audit/audit.service';
import { AuditEvent, AuditResource } from '../../common/events/audit-events';

@UseGuards(JwtAuthGuard)
@Controller('collections')
export class CollectionController {
  constructor(
    private readonly settings: InstanceSettingRepo,
    private readonly collections: CollectionService,
    private readonly workspaceAbility: WorkspaceAbilityFactory,
    @Inject(AUDIT_SERVICE) private readonly audit: IAuditService,
  ) {}

  @HttpCode(HttpStatus.OK)
  @Post('status')
  async status(@AuthWorkspace() workspace: Workspace) {
    return {
      enabled: await this.settings.isCollectionsEnabled(workspace.id),
    };
  }

  @HttpCode(HttpStatus.OK)
  @Post('setting/update')
  async updateSetting(
    @Body() dto: CollectionsSettingDto,
    @AuthUser() user: User,
    @AuthWorkspace() workspace: Workspace,
  ) {
    const ability = this.workspaceAbility.createForUser(user, workspace);
    if (
      ability.cannot(WorkspaceCaslAction.Manage, WorkspaceCaslSubject.Settings)
    ) {
      throw new ForbiddenException();
    }
    const before = await this.settings.isCollectionsEnabled(workspace.id);
    await this.settings.setCollectionsEnabled(workspace.id, dto.enabled);
    if (before !== dto.enabled) {
      await this.audit.log({
        event: AuditEvent.INSTANCE_COLLECTIONS_SETTING_UPDATED,
        resourceType: AuditResource.WORKSPACE,
        resourceId: workspace.id,
        changes: {
          before: { enabled: before },
          after: { enabled: dto.enabled },
        },
      });
    }
    return { enabled: dto.enabled };
  }

  @UseGuards(CollectionsEnabledGuard)
  @HttpCode(HttpStatus.OK)
  @Post('create')
  create(
    @Body() dto: CreateCollectionDto,
    @AuthUser() user: User,
    @AuthWorkspace() workspace: Workspace,
  ) {
    return this.collections.createCollection(dto, user, workspace);
  }

  @UseGuards(CollectionsEnabledGuard)
  @HttpCode(HttpStatus.OK)
  @Post('info')
  info(@Body() dto: CollectionIdDto, @AuthUser() user: User) {
    return this.collections.getCollection(dto.collectionId, user);
  }

  @UseGuards(CollectionsEnabledGuard)
  @HttpCode(HttpStatus.OK)
  @Post('info-by-page')
  infoByPage(@Body() dto: CollectionPageDto, @AuthUser() user: User) {
    return this.collections.getCollectionByPage(dto.pageId, user);
  }

  @UseGuards(CollectionsEnabledGuard)
  @HttpCode(HttpStatus.OK)
  @Post('record-info')
  recordInfo(@Body() dto: CollectionPageDto, @AuthUser() user: User) {
    return this.collections.getRecordInfo(dto.pageId, user);
  }

  @UseGuards(CollectionsEnabledGuard)
  @HttpCode(HttpStatus.OK)
  @Post('archive')
  archive(
    @Body() dto: ArchiveCollectionDto,
    @AuthUser() user: User,
    @AuthWorkspace() workspace: Workspace,
  ) {
    return this.collections.archiveCollection(dto, user, workspace);
  }

  @UseGuards(CollectionsEnabledGuard)
  @HttpCode(HttpStatus.OK)
  @Post('restore')
  restore(
    @Body() dto: RestoreCollectionDto,
    @AuthUser() user: User,
    @AuthWorkspace() workspace: Workspace,
  ) {
    return this.collections.restoreCollection(dto, user, workspace);
  }

  @UseGuards(CollectionsEnabledGuard)
  @HttpCode(HttpStatus.OK)
  @Post('records/create')
  createRecord(@Body() dto: CreateRecordDto, @AuthUser() user: User) {
    return this.collections.createRecord(dto, user);
  }

  @UseGuards(CollectionsEnabledGuard)
  @HttpCode(HttpStatus.OK)
  @Post('records/archive')
  archiveRecord(@Body() dto: ArchiveRecordDto, @AuthUser() user: User) {
    return this.collections.archiveRecord(dto, user);
  }

  @UseGuards(CollectionsEnabledGuard)
  @HttpCode(HttpStatus.OK)
  @Post('records/restore')
  restoreRecord(@Body() dto: RestoreRecordDto, @AuthUser() user: User) {
    return this.collections.restoreRecord(dto, user);
  }

  @UseGuards(CollectionsEnabledGuard)
  @HttpCode(HttpStatus.OK)
  @Post('properties/create')
  createProperty(@Body() dto: CreatePropertyDto, @AuthUser() user: User) {
    return this.collections.createProperty(dto, user);
  }

  @UseGuards(CollectionsEnabledGuard)
  @HttpCode(HttpStatus.OK)
  @Post('properties/update')
  updateProperty(@Body() dto: UpdatePropertyDto, @AuthUser() user: User) {
    return this.collections.updateProperty(dto, user);
  }

  @UseGuards(CollectionsEnabledGuard)
  @HttpCode(HttpStatus.OK)
  @Post('properties/archive')
  archiveProperty(@Body() dto: ArchivePropertyDto, @AuthUser() user: User) {
    return this.collections.archiveProperty(dto, user);
  }

  @UseGuards(CollectionsEnabledGuard)
  @HttpCode(HttpStatus.OK)
  @Post('options/create')
  createOption(@Body() dto: CreateOptionDto, @AuthUser() user: User) {
    return this.collections.createOption(dto, user);
  }

  @UseGuards(CollectionsEnabledGuard)
  @HttpCode(HttpStatus.OK)
  @Post('options/update')
  updateOption(@Body() dto: UpdateOptionDto, @AuthUser() user: User) {
    return this.collections.updateOption(dto, user);
  }

  @UseGuards(CollectionsEnabledGuard)
  @HttpCode(HttpStatus.OK)
  @Post('options/archive')
  archiveOption(@Body() dto: ArchiveOptionDto, @AuthUser() user: User) {
    return this.collections.archiveOption(dto, user);
  }

  @UseGuards(CollectionsEnabledGuard)
  @HttpCode(HttpStatus.OK)
  @Post('values/set')
  setValue(@Body() dto: SetCollectionValueDto, @AuthUser() user: User) {
    return this.collections.setValue(dto, user);
  }

  @UseGuards(CollectionsEnabledGuard)
  @HttpCode(HttpStatus.OK)
  @Post('titles/set')
  setTitle(@Body() dto: SetRecordTitleDto, @AuthUser() user: User) {
    return this.collections.setTitle(dto, user);
  }

  @UseGuards(CollectionsEnabledGuard)
  @HttpCode(HttpStatus.OK)
  @Post('query')
  query(@Body() dto: QueryCollectionDto, @AuthUser() user: User) {
    return this.collections.query(dto, user);
  }

  @UseGuards(CollectionsEnabledGuard)
  @HttpCode(HttpStatus.OK)
  @Post('views/update')
  updateView(@Body() dto: UpdateCollectionViewDto, @AuthUser() user: User) {
    return this.collections.updateView(dto, user);
  }

  @UseGuards(CollectionsEnabledGuard)
  @HttpCode(HttpStatus.OK)
  @Post('events')
  events(@Body() dto: CollectionEventsDto, @AuthUser() user: User) {
    return this.collections.events(dto, user);
  }

  @UseGuards(CollectionsEnabledGuard)
  @HttpCode(HttpStatus.OK)
  @Post('csv/export')
  exportCsv(@Body() dto: CollectionIdDto, @AuthUser() user: User) {
    return this.collections.exportCsv(dto.collectionId, user);
  }

  @UseGuards(CollectionsEnabledGuard)
  @HttpCode(HttpStatus.OK)
  @Post('csv/preview')
  previewCsv(@Body() dto: CollectionCsvPreviewDto, @AuthUser() user: User) {
    return this.collections.previewCsv(dto, user);
  }

  @UseGuards(CollectionsEnabledGuard)
  @HttpCode(HttpStatus.OK)
  @Post('import/commit')
  commitImport(
    @Body() dto: CollectionImportCommitDto,
    @AuthUser() user: User,
    @AuthWorkspace() workspace: Workspace,
  ) {
    return this.collections.commitImport(dto, user, workspace);
  }

  @UseGuards(CollectionsEnabledGuard)
  @HttpCode(HttpStatus.OK)
  @Post('archive/export')
  exportArchive(@Body() dto: CollectionIdDto, @AuthUser() user: User) {
    return this.collections.exportCanonicalArchive(dto.collectionId, user);
  }

  @UseGuards(CollectionsEnabledGuard)
  @HttpCode(HttpStatus.OK)
  @Post('archive/preview')
  previewArchive(
    @Body() dto: CollectionCanonicalPreviewDto,
    @AuthUser() user: User,
  ) {
    return this.collections.previewCanonicalArchive(dto, user);
  }
}
