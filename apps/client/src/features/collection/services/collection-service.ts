import api from "@/lib/api-client";
import type {
  CollectionFeatureStatus,
  CollectionInfo,
  CollectionEvent,
  CollectionProperty,
  CollectionPropertyOption,
  CollectionQueryResult,
  CollectionRecordInfo,
  CollectionView,
  CreateCollectionInput,
  SetCollectionValueInput,
} from "../types/collection.types";

export async function getCollectionFeatureStatus(): Promise<CollectionFeatureStatus> {
  const response = await api.post<CollectionFeatureStatus>(
    "/collections/status",
  );
  return response.data;
}

export async function updateCollectionFeatureStatus(
  enabled: boolean,
): Promise<CollectionFeatureStatus> {
  const response = await api.post<CollectionFeatureStatus>(
    "/collections/setting/update",
    { enabled },
  );
  return response.data;
}

export async function createCollection(
  input: CreateCollectionInput,
): Promise<CollectionInfo> {
  const response = await api.post<CollectionInfo>("/collections/create", input);
  return response.data;
}

export async function getCollectionByPage(
  pageId: string,
): Promise<CollectionInfo> {
  const response = await api.post<CollectionInfo>("/collections/info-by-page", {
    pageId,
  });
  return response.data;
}

export async function getCollectionRecordInfo(
  pageId: string,
): Promise<CollectionRecordInfo> {
  const response = await api.post<CollectionRecordInfo>(
    "/collections/record-info",
    { pageId },
  );
  return response.data;
}

export async function queryCollection(input: {
  collectionId: string;
  viewId?: string;
  cursor?: string;
  limit?: number;
}): Promise<CollectionQueryResult> {
  const response = await api.post<CollectionQueryResult>(
    "/collections/query",
    input,
  );
  return response.data;
}

export async function createCollectionRecord(input: {
  collectionId: string;
  expectedSchemaRevision: number;
  title?: string;
  initialValues?: Record<string, unknown>;
}) {
  const response = await api.post("/collections/records/create", input);
  return response.data;
}

export async function archiveCollectionRecord(input: {
  collectionId: string;
  recordPageId: string;
}) {
  await api.post("/collections/records/archive", input);
}

export async function setCollectionValue(input: SetCollectionValueInput) {
  const response = await api.post("/collections/values/set", input);
  return response.data;
}

export async function setCollectionTitle(input: {
  collectionId: string;
  recordPageId: string;
  title: string;
  expectedRevision: number;
}) {
  const response = await api.post("/collections/titles/set", input);
  return response.data;
}

export async function createCollectionProperty(input: {
  collectionId: string;
  expectedSchemaRevision: number;
  name: string;
  type: string;
  config?: Record<string, unknown>;
  viewId?: string;
  expectedViewRevision?: number;
}) {
  const response = await api.post<
    CollectionProperty & { schemaRevision: number; viewRevision?: number }
  >("/collections/properties/create", input);
  return response.data;
}

export async function updateCollectionProperty(input: {
  propertyId: string;
  expectedRevision: number;
  name?: string;
  config?: Record<string, unknown>;
}) {
  const response = await api.post("/collections/properties/update", input);
  return response.data;
}

export async function archiveCollectionProperty(input: {
  propertyId: string;
  expectedRevision: number;
}) {
  const response = await api.post("/collections/properties/archive", input);
  return response.data;
}

export async function createCollectionOption(input: {
  propertyId: string;
  expectedPropertyRevision: number;
  name: string;
  color?: string;
  statusGroup?: "not_started" | "in_progress" | "complete";
}) {
  const response = await api.post<{
    option: CollectionPropertyOption;
    propertyRevision: number;
    schemaRevision: number;
  }>("/collections/options/create", input);
  return response.data;
}

export async function updateCollectionView(input: {
  viewId: string;
  expectedRevision: number;
  name: string;
  definition: CollectionView["definition"];
}): Promise<CollectionView> {
  const response = await api.post<CollectionView>(
    "/collections/views/update",
    input,
  );
  return response.data;
}

export async function archiveCollection(input: {
  collectionId: string;
  expectedSchemaRevision: number;
}) {
  await api.post("/collections/archive", input);
}

export async function getCollectionEvents(
  collectionId: string,
  limit = 100,
): Promise<CollectionEvent[]> {
  const response = await api.post<CollectionEvent[]>("/collections/events", {
    collectionId,
    limit,
  });
  return response.data;
}

export async function exportCollectionCsv(collectionId: string) {
  const response = await api.post<{
    fileName: string;
    csv: string;
    lossReport: string[];
  }>("/collections/csv/export", { collectionId });
  return response.data;
}

export async function previewCollectionCsv(collectionId: string, csv: string) {
  const response = await api.post("/collections/csv/preview", {
    collectionId,
    csv,
  });
  return response.data;
}

export async function exportCollectionArchive(collectionId: string) {
  const response = await api.post("/collections/archive/export", {
    collectionId,
  });
  return response.data;
}

export async function previewCollectionArchive(input: {
  spaceId: string;
  archive: Record<string, unknown>;
  expectedSchemaRevision: number;
}) {
  const response = await api.post("/collections/archive/preview", input);
  return response.data;
}

export async function commitCollectionImport(input: {
  stageId: string;
  expectedSchemaRevision: number;
}) {
  const response = await api.post("/collections/import/commit", input);
  return response.data;
}
