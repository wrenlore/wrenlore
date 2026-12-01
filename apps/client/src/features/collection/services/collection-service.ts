import api from "@/lib/api-client";
import type { CollectionFeatureStatus } from "../types/collection.types";

export async function getCollectionFeatureStatus(): Promise<CollectionFeatureStatus> {
  const response = await api.post<CollectionFeatureStatus>(
    "/collections/status",
  );
  return response.data;
}
