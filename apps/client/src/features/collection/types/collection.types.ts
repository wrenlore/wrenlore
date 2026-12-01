import type { IPage } from "@/features/page/types/page.types";

export type CollectionPropertyType =
  | "text"
  | "number"
  | "select"
  | "status"
  | "date"
  | "person";

export type CollectionFieldReference =
  | { kind: "title" }
  | { kind: "property"; propertyId: string };

export interface CollectionFeatureStatus {
  enabled: boolean;
}

export type CollectionCellState =
  | { state: "absent"; revision: 0 }
  | { state: "cleared"; type: CollectionPropertyType; revision: number }
  | {
      state: "set";
      type: CollectionPropertyType;
      value: string;
      revision: number;
    };

export interface CollectionPropertyOption {
  id: string;
  propertyId: string;
  name: string;
  color?: string | null;
  position: string;
  statusGroup?: "not_started" | "in_progress" | "complete" | null;
  revision: number;
  archivedAt?: string | null;
}

export interface CollectionProperty {
  id: string;
  collectionId: string;
  name: string;
  type: CollectionPropertyType;
  config: Record<string, unknown>;
  position: string;
  revision: number;
  options: CollectionPropertyOption[];
}

export interface CollectionFilter {
  field: CollectionFieldReference;
  operator:
    | "equals"
    | "not_equals"
    | "contains"
    | "starts_with"
    | "greater_than"
    | "greater_than_or_equal"
    | "less_than"
    | "less_than_or_equal"
    | "is_empty"
    | "is_not_empty";
  value?: string | number | boolean;
}

export interface CollectionSort {
  field: CollectionFieldReference;
  direction: "asc" | "desc";
}

export type CollectionSummaryFunction =
  | "empty"
  | "filled"
  | "unique"
  | "sum"
  | "average"
  | "min"
  | "max"
  | "median"
  | "range"
  | "stddev"
  | "earliest"
  | "latest";

export interface CollectionSummary {
  field: CollectionFieldReference;
  function: CollectionSummaryFunction;
}

export interface CollectionViewDefinition {
  definitionVersion: 1;
  layout: "table";
  visibleColumns: CollectionFieldReference[];
  columnConfig: Record<string, { width?: number }>;
  filters: CollectionFilter[];
  sorts: CollectionSort[];
  summaries: CollectionSummary[];
  group?: { kind: "property"; propertyId: string };
  pageSize: number;
  creationDefaults?: Record<string, string | number | null>;
  extensions?: Record<string, unknown>;
}

export interface CollectionView {
  id: string;
  collectionId: string;
  name: string;
  layout: "table";
  position: string;
  revision: number;
  definition: CollectionViewDefinition;
}

export interface CollectionPerson {
  id: string;
  name?: string | null;
  email: string;
  avatarUrl?: string | null;
}

export interface CollectionInfo {
  id: string;
  pageId: string;
  workspaceId: string;
  spaceId: string;
  schemaRevision: number;
  page: IPage;
  permissions: { canEdit: boolean };
  people: CollectionPerson[];
  properties: CollectionProperty[];
  views: CollectionView[];
}

export interface CollectionResultRow {
  pageId: string;
  slugId: string;
  title: string;
  titleRevision: number;
  canEdit: boolean;
  values: Record<string, CollectionCellState>;
}

export interface CollectionSummaryResult {
  field: CollectionFieldReference;
  function: CollectionSummaryFunction;
  value: string | number | null;
}

export interface CollectionGroupResult {
  key: string | null;
  label: string;
  count: number;
  summaries: CollectionSummaryResult[];
}

export interface CollectionQueryResult {
  collectionId: string;
  schemaRevision: number;
  viewId: string;
  viewRevision: number;
  rows: CollectionResultRow[];
  nextCursor: string | null;
  total: number;
  summaries: CollectionSummaryResult[];
  groups?: CollectionGroupResult[];
}

export interface CollectionRecordInfo {
  collection: CollectionInfo;
  record: CollectionResultRow;
}

export interface CollectionEvent {
  id: string;
  collectionId: string;
  recordPageId?: string | null;
  propertyId?: string | null;
  actorId?: string | null;
  actorType: "user" | "agent" | "system";
  agentName?: string | null;
  operation: string;
  baseRevision?: number | null;
  committedRevision?: number | null;
  beforeValue?: unknown;
  afterValue?: unknown;
  createdAt: string;
}

export interface CreateCollectionInput {
  title: string;
  spaceId: string;
  parentPageId?: string;
  description?: string;
}

export interface SetCollectionValueInput {
  collectionId: string;
  recordPageId: string;
  propertyId: string;
  expectedRevision: number;
  value?: unknown;
  clear?: boolean;
}
