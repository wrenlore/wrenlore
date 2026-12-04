import {
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { notifications } from "@mantine/notifications";
import {
  archiveCollection,
  archiveCollectionProperty,
  archiveCollectionRecord,
  createCollection,
  createCollectionOption,
  createCollectionProperty,
  createCollectionRecord,
  getCollectionByPage,
  getCollectionRecordInfo,
  getCollectionFeatureStatus,
  getCollectionEvents,
  queryCollection,
  setCollectionTitle,
  setCollectionValue,
  updateCollectionFeatureStatus,
  updateCollectionProperty,
  updateCollectionView,
} from "../services/collection-service";
import useCurrentUser from "@/features/user/hooks/use-current-user";
import type {
  CollectionInfo,
  CollectionView,
  CreateCollectionInput,
  SetCollectionValueInput,
} from "../types/collection.types";

const conflictMessage = (error: unknown) => {
  const response = (
    error as {
      response?: { status?: number; data?: { code?: string } };
    }
  )?.response;
  if (response?.data?.code === "COLLECTION_PROPERTY_IN_USE") {
    return "This property is still used by a view. See the dialog for details.";
  }
  return response?.status === 409
    ? "This Collection changed elsewhere. The latest values have been loaded."
    : "The Collection could not be updated.";
};

function useCollectionWriteInvalidation(collectionId?: string) {
  const client = useQueryClient();
  return async () => {
    await Promise.all([
      client.invalidateQueries({ queryKey: ["collection"] }),
      client.invalidateQueries({ queryKey: ["collection-rows", collectionId] }),
      client.invalidateQueries({
        queryKey: ["collection-events", collectionId],
      }),
      client.invalidateQueries({ queryKey: ["collection-record"] }),
      client.invalidateQueries({ queryKey: ["pages"] }),
    ]);
  };
}

export function useCollectionFeatureStatus() {
  const workspaceId = useCurrentUser().data?.workspace.id;
  return useQuery({
    queryKey: ["collection-feature-status", workspaceId],
    queryFn: getCollectionFeatureStatus,
    enabled: Boolean(workspaceId),
    staleTime: 60_000,
  });
}

export function useUpdateCollectionFeatureStatus() {
  const client = useQueryClient();
  const workspaceId = useCurrentUser().data?.workspace.id;
  return useMutation({
    mutationFn: updateCollectionFeatureStatus,
    onSuccess: (status) => {
      client.setQueryData(["collection-feature-status", workspaceId], status);
      notifications.show({
        message: status.enabled
          ? "Collections enabled"
          : "Collections disabled",
      });
    },
  });
}

export function useCollectionByPage(pageId?: string) {
  return useQuery({
    queryKey: ["collection", pageId],
    queryFn: () => getCollectionByPage(pageId!),
    enabled: Boolean(pageId),
  });
}

export function useCollectionRecord(pageId?: string) {
  return useQuery({
    queryKey: ["collection-record", pageId],
    queryFn: () => getCollectionRecordInfo(pageId!),
    enabled: Boolean(pageId),
  });
}

export function useCollectionEvents(collectionId?: string, enabled = true) {
  return useQuery({
    queryKey: ["collection-events", collectionId],
    queryFn: () => getCollectionEvents(collectionId!),
    enabled: Boolean(collectionId) && enabled,
  });
}

export function useCollectionRows(
  collection: CollectionInfo | undefined,
  view: CollectionView | undefined,
) {
  return useInfiniteQuery({
    queryKey: ["collection-rows", collection?.id, view?.id, view?.revision],
    queryFn: ({ pageParam }) =>
      queryCollection({
        collectionId: collection!.id,
        viewId: view!.id,
        cursor: pageParam ?? undefined,
        limit: view!.definition.pageSize,
      }),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    enabled: Boolean(collection && view),
  });
}

export function useCreateCollection() {
  return useMutation<CollectionInfo, Error, CreateCollectionInput>({
    mutationFn: createCollection,
  });
}

export function useCreateCollectionRecord(collectionId?: string) {
  const invalidate = useCollectionWriteInvalidation(collectionId);
  return useMutation({
    mutationFn: createCollectionRecord,
    onSuccess: invalidate,
    onError: (error) =>
      notifications.show({ message: conflictMessage(error), color: "red" }),
  });
}

export function useSetCollectionValue(collectionId?: string) {
  const invalidate = useCollectionWriteInvalidation(collectionId);
  return useMutation({
    mutationFn: (input: SetCollectionValueInput) => setCollectionValue(input),
    onSuccess: invalidate,
    onError: async (error) => {
      await invalidate();
      notifications.show({ message: conflictMessage(error), color: "red" });
    },
  });
}

export function useSetCollectionTitle(collectionId?: string) {
  const invalidate = useCollectionWriteInvalidation(collectionId);
  return useMutation({
    mutationFn: setCollectionTitle,
    onSuccess: invalidate,
    onError: async (error) => {
      await invalidate();
      notifications.show({ message: conflictMessage(error), color: "red" });
    },
  });
}

export function useCreateCollectionProperty(collectionId?: string) {
  const invalidate = useCollectionWriteInvalidation(collectionId);
  return useMutation({
    mutationFn: createCollectionProperty,
    onSuccess: invalidate,
    onError: (error) =>
      notifications.show({ message: conflictMessage(error), color: "red" }),
  });
}

export function useUpdateCollectionProperty(collectionId?: string) {
  const invalidate = useCollectionWriteInvalidation(collectionId);
  return useMutation({
    mutationFn: updateCollectionProperty,
    onSuccess: invalidate,
    onError: (error) =>
      notifications.show({ message: conflictMessage(error), color: "red" }),
  });
}

export function useArchiveCollectionProperty(collectionId?: string) {
  const invalidate = useCollectionWriteInvalidation(collectionId);
  return useMutation({
    mutationFn: archiveCollectionProperty,
    onSuccess: invalidate,
    onError: (error) =>
      notifications.show({ message: conflictMessage(error), color: "red" }),
  });
}

export function useCreateCollectionOption(collectionId?: string) {
  const invalidate = useCollectionWriteInvalidation(collectionId);
  return useMutation({
    mutationFn: createCollectionOption,
    onSuccess: invalidate,
    onError: (error) =>
      notifications.show({ message: conflictMessage(error), color: "red" }),
  });
}

export function useUpdateCollectionView(collectionId?: string) {
  const invalidate = useCollectionWriteInvalidation(collectionId);
  return useMutation({
    mutationFn: updateCollectionView,
    onSuccess: invalidate,
    onError: async (error) => {
      await invalidate();
      notifications.show({ message: conflictMessage(error), color: "red" });
    },
  });
}

export function useArchiveCollectionRecord(collectionId?: string) {
  const invalidate = useCollectionWriteInvalidation(collectionId);
  return useMutation({
    mutationFn: archiveCollectionRecord,
    onSuccess: invalidate,
  });
}

export function useArchiveCollection(collectionId?: string) {
  const invalidate = useCollectionWriteInvalidation(collectionId);
  return useMutation({
    mutationFn: archiveCollection,
    onSuccess: invalidate,
  });
}
