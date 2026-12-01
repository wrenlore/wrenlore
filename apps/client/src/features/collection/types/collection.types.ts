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

export interface CollectionResultRow {
  pageId: string;
  slugId: string;
  title: string;
  titleRevision: number;
  canEdit: boolean;
  values: Record<string, CollectionCellState>;
}
