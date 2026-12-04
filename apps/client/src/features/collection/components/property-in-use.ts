import type { CollectionView } from "../types/collection.types";

export interface PropertyReference {
  viewId: string;
  kind: string;
}

export interface PropertyInUseError {
  propertyId: string;
  references: PropertyReference[];
  viewNames: Record<string, string>;
}

const kindPhrases: Record<string, string> = {
  visibleColumn: "shown as a column",
  filter: "used in a filter",
  sort: "used in sorting",
  summary: "used in a summary",
  group: "used for grouping",
  creationDefault: "used as a new-record default",
};

export function describePropertyReference(
  propertyName: string,
  viewName: string,
  kind: string,
): string {
  const phrase = kindPhrases[kind] ?? "in use";
  return `${propertyName} is ${phrase} in ${viewName}.`;
}

export function parsePropertyInUseError(
  error: unknown,
  views: CollectionView[],
): PropertyInUseError | null {
  const data = (error as { response?: { data?: Record<string, unknown> } })
    ?.response?.data;
  if (data?.code !== "COLLECTION_PROPERTY_IN_USE") return null;
  const references = Array.isArray(data.references)
    ? (data.references as PropertyReference[])
    : [];
  const dependentViews = Array.isArray(data.dependentViews)
    ? (data.dependentViews as Array<{ id: string; name: string }>)
    : [];
  const viewName = (viewId: string) =>
    dependentViews.find((view) => view.id === viewId)?.name ??
    views.find((view) => view.id === viewId)?.name ??
    "a view";
  return {
    propertyId: String(data.propertyId ?? ""),
    references: references.map((reference) => ({
      viewId: reference.viewId,
      kind: reference.kind,
    })),
    viewNames: Object.fromEntries(
      references.map((reference) => [
        reference.viewId,
        viewName(reference.viewId),
      ]),
    ),
  };
}
