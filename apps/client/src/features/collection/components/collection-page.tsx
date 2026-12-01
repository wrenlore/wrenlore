import {
  ActionIcon,
  Badge,
  Button,
  Group,
  Loader,
  Menu,
  Modal,
  Select,
  Stack,
  Text,
} from "@mantine/core";
import { useDisclosure } from "@mantine/hooks";
import {
  IconAdjustments,
  IconDots,
  IconPlus,
  IconTableColumn,
  IconTrash,
  IconHistory,
  IconArrowsExchange,
} from "@tabler/icons-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router";
import type { IPage } from "@/features/page/types/page.types";
import {
  useArchiveCollection,
  useArchiveCollectionRecord,
  useCollectionByPage,
  useCollectionRows,
  useCreateCollectionRecord,
} from "../queries/collection-query";
import type {
  CollectionFieldReference,
  CollectionProperty,
} from "../types/collection.types";
import { FieldModal } from "./field-modal";
import { TitleCell, ValueCell } from "./collection-cell";
import { ViewSettings } from "./view-settings";
import classes from "./collection.module.css";
import { CollectionHistory } from "./collection-history";
import { CollectionInterchange } from "./collection-interchange";

const ROW_HEIGHT = 42;
const OVERSCAN = 8;

function fieldKey(field: CollectionFieldReference) {
  return field.kind === "title" ? "title" : field.propertyId;
}

export function CollectionPage({ page }: { page: IPage }) {
  const navigate = useNavigate();
  const { data: collection, isLoading, isError } = useCollectionByPage(page.id);
  const [viewId, setViewId] = useState<string | null>(null);
  const [editingProperty, setEditingProperty] = useState<
    CollectionProperty | undefined
  >();
  const [fieldOpened, fieldActions] = useDisclosure(false);
  const [viewOpened, viewActions] = useDisclosure(false);
  const [archiveOpened, archiveActions] = useDisclosure(false);
  const [historyOpened, historyActions] = useDisclosure(false);
  const [interchangeOpened, interchangeActions] = useDisclosure(false);

  const view =
    collection?.views.find((candidate) => candidate.id === viewId) ??
    collection?.views[0];
  const rowsQuery = useCollectionRows(collection, view);
  const createRecord = useCreateCollectionRecord(collection?.id);
  const archiveRecord = useArchiveCollectionRecord(collection?.id);
  const archiveCollection = useArchiveCollection(collection?.id);

  useEffect(() => {
    if (!viewId && collection?.views[0]) setViewId(collection.views[0].id);
  }, [collection, viewId]);

  const rows = useMemo(() => {
    const seen = new Set<string>();
    return (
      rowsQuery.data?.pages.flatMap((result) =>
        result.rows.filter((row) => {
          if (seen.has(row.pageId)) return false;
          seen.add(row.pageId);
          return true;
        }),
      ) ?? []
    );
  }, [rowsQuery.data]);

  const firstResult = rowsQuery.data?.pages[0];
  const total = firstResult?.total ?? rows.length;
  const visibleFields = view?.definition.visibleColumns ?? [
    { kind: "title" as const },
  ];
  const properties = new Map(
    collection?.properties.map((property) => [property.id, property]) ?? [],
  );
  const columnWidths = visibleFields.map((field) => {
    const key =
      field.kind === "title" ? "title" : `property:${field.propertyId}`;
    const configured = view?.definition.columnConfig[key]?.width;
    return configured ?? (field.kind === "title" ? 280 : 190);
  });
  const gridTemplate = columnWidths
    .map((width) => `${width}px`)
    .concat("44px")
    .join(" ");
  const gridWidth = columnWidths.reduce((sum, width) => sum + width, 44);

  const viewportRef = useRef<HTMLDivElement>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewportHeight, setViewportHeight] = useState(560);
  const start = Math.max(0, Math.floor(scrollTop / ROW_HEIGHT) - OVERSCAN);
  const end = Math.min(
    rows.length,
    Math.ceil((scrollTop + viewportHeight) / ROW_HEIGHT) + OVERSCAN,
  );
  const canvasRows = rows.length + (rowsQuery.hasNextPage ? 1 : 0);

  useEffect(() => {
    const viewport = viewportRef.current;
    if (!viewport) return;
    const observer = new ResizeObserver(() =>
      setViewportHeight(viewport.clientHeight),
    );
    observer.observe(viewport);
    setViewportHeight(viewport.clientHeight);
    return () => observer.disconnect();
  }, [collection?.id]);

  useEffect(() => {
    if (
      end >= Math.max(0, rows.length - 10) &&
      rowsQuery.hasNextPage &&
      !rowsQuery.isFetchingNextPage
    ) {
      rowsQuery.fetchNextPage();
    }
  }, [end, rows.length, rowsQuery.hasNextPage, rowsQuery.isFetchingNextPage]);

  if (isLoading) {
    return (
      <div className={classes.state}>
        <Loader size="sm" />
      </div>
    );
  }
  if (isError || !collection || !view) {
    return (
      <div className={classes.state}>
        <Text fw={500}>Collection unavailable</Text>
        <Text size="sm" c="dimmed">
          It may be disabled, archived, or you may no longer have access.
        </Text>
      </div>
    );
  }

  const addRecord = () =>
    createRecord.mutate({
      collectionId: collection.id,
      expectedSchemaRevision: collection.schemaRevision,
      title: "",
      initialValues: view.definition.creationDefaults,
    });

  const doArchiveCollection = async () => {
    await archiveCollection.mutateAsync({
      collectionId: collection.id,
      expectedSchemaRevision: collection.schemaRevision,
    });
    navigate(`/s/${page.space?.slug ?? ""}`);
  };

  return (
    <div className={classes.collection}>
      <div className={classes.toolbar}>
        <Group gap="xs">
          <Select
            aria-label="Collection view"
            data={collection.views.map((item) => ({
              value: item.id,
              label: item.name,
            }))}
            value={view.id}
            onChange={setViewId}
            allowDeselect={false}
            w={180}
          />
          <Button
            variant="default"
            leftSection={<IconAdjustments size={16} />}
            onClick={viewActions.open}
          >
            View
          </Button>
          {view.definition.group && firstResult?.groups && (
            <Group gap={6} className={classes.groupSummary}>
              {firstResult.groups.slice(0, 5).map((group) => (
                <Badge key={group.key ?? "empty"} variant="light" color="gray">
                  {group.key ?? "Empty"}: {group.count}
                </Badge>
              ))}
            </Group>
          )}
        </Group>
        <Group gap="xs">
          <Text size="sm" c="dimmed">
            {total.toLocaleString()} {total === 1 ? "record" : "records"}
          </Text>
          {collection.permissions.canEdit && (
            <>
              <Button
                variant="default"
                leftSection={<IconTableColumn size={16} />}
                onClick={() => {
                  setEditingProperty(undefined);
                  fieldActions.open();
                }}
              >
                Property
              </Button>
              <Button
                leftSection={<IconPlus size={16} />}
                loading={createRecord.isPending}
                onClick={addRecord}
              >
                New record
              </Button>
              <Menu position="bottom-end" shadow="sm">
                <Menu.Target>
                  <ActionIcon variant="default" aria-label="Collection actions">
                    <IconDots size={18} />
                  </ActionIcon>
                </Menu.Target>
                <Menu.Dropdown>
                  <Menu.Item
                    leftSection={<IconArrowsExchange size={16} />}
                    onClick={interchangeActions.open}
                  >
                    Import and export
                  </Menu.Item>
                  <Menu.Divider />
                  <Menu.Item
                    color="red"
                    leftSection={<IconTrash size={16} />}
                    onClick={archiveActions.open}
                  >
                    Archive Collection
                  </Menu.Item>
                </Menu.Dropdown>
              </Menu>
            </>
          )}
          <Button
            variant="subtle"
            color="gray"
            leftSection={<IconHistory size={16} />}
            onClick={historyActions.open}
          >
            History
          </Button>
        </Group>
      </div>

      <div className={classes.tableFrame} role="grid" aria-rowcount={total + 1}>
        <div
          ref={viewportRef}
          className={classes.viewport}
          onScroll={(event) => setScrollTop(event.currentTarget.scrollTop)}
        >
          <div
            className={classes.headerRow}
            role="row"
            style={{ gridTemplateColumns: gridTemplate, width: gridWidth }}
          >
            {visibleFields.map((field) => {
              const property =
                field.kind === "property"
                  ? properties.get(field.propertyId)
                  : undefined;
              return (
                <div
                  className={classes.headerCell}
                  role="columnheader"
                  key={fieldKey(field)}
                >
                  {property && collection.permissions.canEdit ? (
                    <button
                      type="button"
                      className={classes.fieldButton}
                      onClick={() => {
                        setEditingProperty(property);
                        fieldActions.open();
                      }}
                    >
                      {property.name}
                    </button>
                  ) : (
                    <span>
                      {field.kind === "title" ? "Title" : property?.name}
                    </span>
                  )}
                </div>
              );
            })}
            <div className={classes.headerCell} role="columnheader" />
          </div>
          {rowsQuery.isLoading ? (
            <div className={classes.state}>
              <Loader size="sm" />
            </div>
          ) : total === 0 ? (
            <div className={classes.empty}>
              <Text fw={500}>No records in this view</Text>
              <Text size="sm" c="dimmed">
                Add a record or change the view filters.
              </Text>
            </div>
          ) : (
            <div
              className={classes.rowCanvas}
              style={{ height: canvasRows * ROW_HEIGHT, width: gridWidth }}
            >
              {Array.from({ length: Math.max(0, end - start) }, (_, offset) => {
                const index = start + offset;
                const row = rows[index];
                if (!row) {
                  return (
                    <div
                      key={`loading-${index}`}
                      className={classes.loadingRow}
                      style={{ top: index * ROW_HEIGHT }}
                    />
                  );
                }
                return (
                  <div
                    key={row.pageId}
                    className={classes.dataRow}
                    role="row"
                    aria-rowindex={index + 2}
                    style={{
                      top: index * ROW_HEIGHT,
                      gridTemplateColumns: gridTemplate,
                      width: gridWidth,
                    }}
                  >
                    {visibleFields.map((field) => {
                      const property =
                        field.kind === "property"
                          ? properties.get(field.propertyId)
                          : undefined;
                      return (
                        <div
                          className={classes.dataCell}
                          role="gridcell"
                          key={fieldKey(field)}
                        >
                          {field.kind === "title" ? (
                            <TitleCell
                              collection={collection}
                              row={row}
                              spaceSlug={page.space?.slug ?? ""}
                            />
                          ) : property ? (
                            <ValueCell
                              collection={collection}
                              property={property}
                              row={row}
                            />
                          ) : null}
                        </div>
                      );
                    })}
                    <div className={classes.dataCell} role="gridcell">
                      {row.canEdit && (
                        <Menu position="bottom-end" shadow="sm">
                          <Menu.Target>
                            <ActionIcon
                              variant="subtle"
                              color="gray"
                              size="sm"
                              aria-label="Record actions"
                            >
                              <IconDots size={16} />
                            </ActionIcon>
                          </Menu.Target>
                          <Menu.Dropdown>
                            <Menu.Item
                              color="red"
                              leftSection={<IconTrash size={15} />}
                              onClick={() =>
                                archiveRecord.mutate({
                                  collectionId: collection.id,
                                  recordPageId: row.pageId,
                                })
                              }
                            >
                              Archive record
                            </Menu.Item>
                          </Menu.Dropdown>
                        </Menu>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>

      <FieldModal
        collection={collection}
        property={editingProperty}
        opened={fieldOpened}
        onClose={fieldActions.close}
      />
      <ViewSettings
        collection={collection}
        view={view}
        opened={viewOpened}
        onClose={viewActions.close}
      />
      <Modal
        opened={archiveOpened}
        onClose={archiveActions.close}
        title="Archive Collection"
        centered
      >
        <Stack>
          <Text size="sm">
            The Collection will move to trash with its records and can be
            restored.
          </Text>
          <Group justify="end">
            <Button variant="default" onClick={archiveActions.close}>
              Cancel
            </Button>
            <Button
              color="red"
              loading={archiveCollection.isPending}
              onClick={doArchiveCollection}
            >
              Archive
            </Button>
          </Group>
        </Stack>
      </Modal>
      <CollectionHistory
        collectionId={collection.id}
        opened={historyOpened}
        onClose={historyActions.close}
      />
      <CollectionInterchange
        collection={collection}
        opened={interchangeOpened}
        onClose={interchangeActions.close}
      />
    </div>
  );
}
