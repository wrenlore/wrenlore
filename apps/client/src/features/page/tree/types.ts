export type SpaceTreeNode = {
  id: string;
  slugId: string;
  name: string;
  icon?: string;
  kind?: "document" | "collection" | "collection_record";
  position: string;
  spaceId: string;
  parentPageId: string;
  hasChildren: boolean;
  canEdit?: boolean;
  children: SpaceTreeNode[];
};
