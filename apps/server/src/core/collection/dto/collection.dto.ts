import { Transform, Type } from 'class-transformer';
import {
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { collectionPropertyTypes } from '../collection.types';

export class CollectionIdDto {
  @IsUUID()
  collectionId: string;
}

export class CollectionPageDto {
  @IsUUID()
  pageId: string;
}

export class CreateCollectionDto {
  @IsString()
  @MaxLength(255)
  title: string;

  @IsUUID()
  spaceId: string;

  @IsOptional()
  @IsUUID()
  parentPageId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(5000)
  description?: string;
}

export class ArchiveCollectionDto extends CollectionIdDto {
  @IsInt()
  @Min(1)
  @Type(() => Number)
  expectedSchemaRevision: number;
}

export class RestoreCollectionDto extends CollectionIdDto {
  @IsInt()
  @Min(1)
  @Type(() => Number)
  expectedSchemaRevision: number;
}

export class CreateRecordDto extends CollectionIdDto {
  @IsOptional()
  @IsInt()
  @Min(1)
  @Type(() => Number)
  expectedSchemaRevision?: number;

  @IsOptional()
  @IsString()
  @MaxLength(255)
  title?: string;

  @IsOptional()
  @IsObject()
  initialValues?: Record<string, unknown>;
}

export class CreatePropertyDto extends CollectionIdDto {
  @IsInt()
  @Min(1)
  @Type(() => Number)
  expectedSchemaRevision: number;

  @IsString()
  @MaxLength(255)
  name: string;

  @IsIn(collectionPropertyTypes)
  type: (typeof collectionPropertyTypes)[number];

  @IsOptional()
  @IsObject()
  config?: Record<string, unknown>;

  @IsOptional()
  @IsString()
  position?: string;

  @IsOptional()
  @IsUUID()
  viewId?: string;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Type(() => Number)
  expectedViewRevision?: number;
}

export class UpdatePropertyDto {
  @IsUUID()
  propertyId: string;

  @IsInt()
  @Min(1)
  @Type(() => Number)
  expectedRevision: number;

  @IsOptional()
  @IsString()
  @MaxLength(255)
  name?: string;

  @IsOptional()
  @IsObject()
  config?: Record<string, unknown>;

  @IsOptional()
  @IsString()
  position?: string;
}

export class CreateOptionDto {
  @IsUUID()
  propertyId: string;

  @IsInt()
  @Min(1)
  @Type(() => Number)
  expectedPropertyRevision: number;

  @IsString()
  @MaxLength(255)
  name: string;

  @IsOptional()
  @IsString()
  color?: string;

  @IsOptional()
  @IsString()
  position?: string;

  @IsOptional()
  @IsIn(['not_started', 'in_progress', 'complete'])
  statusGroup?: 'not_started' | 'in_progress' | 'complete';
}

export class ArchivePropertyDto {
  @IsUUID()
  propertyId: string;

  @IsInt()
  @Min(1)
  @Type(() => Number)
  expectedRevision: number;
}

export class ArchiveOptionDto {
  @IsUUID()
  optionId: string;

  @IsInt()
  @Min(1)
  @Type(() => Number)
  expectedRevision: number;
}

export class ArchiveRecordDto extends CollectionIdDto {
  @IsUUID()
  recordPageId: string;
}

export class RestoreRecordDto extends CollectionIdDto {
  @IsUUID()
  recordPageId: string;
}

export class UpdateOptionDto {
  @IsUUID()
  optionId: string;

  @IsInt()
  @Min(1)
  @Type(() => Number)
  expectedRevision: number;

  @IsOptional()
  @IsString()
  @MaxLength(255)
  name?: string;

  @IsOptional()
  @IsString()
  color?: string;

  @IsOptional()
  @IsString()
  position?: string;

  @IsOptional()
  @IsIn(['not_started', 'in_progress', 'complete'])
  statusGroup?: 'not_started' | 'in_progress' | 'complete';
}

export class SetCollectionValueDto extends CollectionIdDto {
  @IsUUID()
  recordPageId: string;

  @IsUUID()
  propertyId: string;

  @IsInt()
  @Min(0)
  @Type(() => Number)
  expectedRevision: number;

  @IsOptional()
  value?: unknown;

  @IsOptional()
  @IsBoolean()
  clear?: boolean;
}

export class SetRecordTitleDto extends CollectionIdDto {
  @IsUUID()
  recordPageId: string;

  @IsString()
  @MaxLength(255)
  title: string;

  @IsInt()
  @Min(0)
  @Type(() => Number)
  expectedRevision: number;
}

export class QueryCollectionDto extends CollectionIdDto {
  @IsOptional()
  @IsUUID()
  viewId?: string;

  @IsOptional()
  @IsArray()
  filters?: unknown[];

  @IsOptional()
  @IsArray()
  sorts?: unknown[];

  @IsOptional()
  @IsObject()
  group?: Record<string, unknown>;

  @IsOptional()
  @IsString()
  cursor?: string;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(100)
  @Type(() => Number)
  limit?: number;
}

export class UpdateCollectionViewDto {
  @IsUUID()
  viewId: string;

  @IsInt()
  @Min(1)
  @Type(() => Number)
  expectedRevision: number;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Type(() => Number)
  expectedSchemaRevision?: number;

  @IsString()
  @MaxLength(255)
  name: string;

  @IsObject()
  definition: Record<string, unknown>;
}

export class CollectionEventsDto extends CollectionIdDto {
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(100)
  @Type(() => Number)
  limit?: number;
}

export class CollectionsSettingDto {
  @Transform(({ value }) => value === true)
  @IsBoolean()
  enabled: boolean;
}

export class CollectionCsvPreviewDto extends CollectionIdDto {
  @IsString()
  @MaxLength(10_000_000)
  csv: string;
}

export class CollectionImportCommitDto {
  @IsUUID()
  stageId: string;

  @IsInt()
  @Min(1)
  @Type(() => Number)
  expectedSchemaRevision: number;
}

export class CollectionCanonicalPreviewDto {
  @IsUUID()
  spaceId: string;

  @IsObject()
  archive: Record<string, unknown>;

  @IsInt()
  @Min(1)
  @Type(() => Number)
  expectedSchemaRevision: number;
}
