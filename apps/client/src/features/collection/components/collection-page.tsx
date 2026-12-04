import {
  ActionIcon,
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
  IconArrowDown,
  IconArrowUp,
  IconCheck,
  IconPencil,
} from "@tabler/icons-react";
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent as ReactDragEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import { useNavigate } from "react-router";
import type { IPage } from "@/features/page/types/page.types";
import {
  useArchiveCollection,
  useArchiveCollectionRecord,
  useCollectionByPage,
  useCollectionRows,
  useCreateCollectionRecord,
  useUpdateCollectionView,
} from "../queries/collection-query";
import type {
  CollectionFieldReference,
  CollectionGroupResult,
  CollectionProperty,
  CollectionPropertyType,
  CollectionResultRow,
  CollectionSummaryFunction,
  CollectionSummaryResult,
} from "../types/collection.types";
import { FieldModal } from "./field-modal";
import { TitleCell, ValueCell } from "./collection-cell";
import { ViewSettings } from "./view-settings";
import classes from "./collection.module.css";
import { CollectionHistory } from "./collection-history";
import { CollectionInterchange } from "./collection-interchange";
import { formatCollectionNumber } from "./collection-format";
import { useAtom } from "jotai";
import { treeDataAtom } from "@/features/page/tree/atoms/tree-data-atom";
import { SimpleTree } from "react-arborist";
import type { SpaceTreeNode } from "@/features/page/tree/types";
import { useQueryEmit } from "@/features/websocket/use-query-emit";
import { invalidateOnDeletePage } from "@/features/page/queries/page-query";

const ROW_HEIGHT = 42;
const OVERSCAN = 8;
const MIN_COLUMN_WIDTH = 80;
const MAX_COLUMN_WIDTH = 800;

function fieldKey(field: CollectionFieldReference) {
  return field.kind === "title" ? "title" : field.propertyId;
}

function fieldConfigKey(field: CollectionFieldReference) {
  return field.kind === "title" ? "title" : `property:${field.propertyId}`;
}

function sameField(
  left: CollectionFieldReference,
  right: CollectionFieldReference,
) {
  return (
    left.kind === right.kind &&
    (left.kind === "title" ||
      (right.kind === "property" && left.propertyId === right.propertyId))
  );
}

function clampColumnWidth(width: number) {
  return Math.min(MAX_COLUMN_WIDTH, Math.max(MIN_COLUMN_WIDTH, width));
}

const COMMON_SUMMARIES: Array<{
  value: CollectionSummaryFunction;
  label: string;
}> = [
  { value: "empty", label: "Empty" },
  { value: "filled", label: "Filled" },
  { value: "unique", label: "Unique" },
];

const NUMBER_SUMMARIES: Array<{
  value: CollectionSummaryFunction;
  label: string;
}> = [
  { value: "sum", label: "Sum" },
  { value: "average", label: "Average" },
  { value: "min", label: "Minimum" },
  { value: "max", label: "Maximum" },
  { value: "median", label: "Median" },
  { value: "range", label: "Range" },
  { value: "stddev", label: "Standard deviation" },
];

const DATE_SUMMARIES: Array<{
  value: CollectionSummaryFunction;
  label: string;
}> = [
  { value: "earliest", label: "Earliest" },
  { value: "latest", label: "Latest" },
  { value: "range", label: "Range" },
];

const SUMMARY_LABELS = new Map(
  [...COMMON_SUMMARIES, ...NUMBER_SUMMARIES, ...DATE_SUMMARIES].map(
    (summary) => [summary.value, summary.label],
  ),
);

function summaryOptions(type?: CollectionPropertyType) {
  if (type === "number") return [...COMMON_SUMMARIES, ...NUMBER_SUMMARIES];
  if (type === "date") return [...COMMON_SUMMARIES, ...DATE_SUMMARIES];
  return COMMON_SUMMARIES;
}

function formatSummary(
  result?: CollectionSummaryResult,
  property?: CollectionProperty,
) {
  if (!result || result.value === null) return "—";
  if (
    property?.type === "number" &&
    (typeof result.value === "number" || typeof result.value === "string")
  ) {
    return formatCollectionNumber(result.value, property?.config);
  }
  return result.value;
}

type CollectionDisplayItem =
  | { kind: "group"; key: string; group: CollectionGroupResult }
  | { kind: "row"; key: string; row: CollectionResultRow };

function groupKey(value: string | null) {
  return value === null ? "group:empty" : `group:${value}`;
}

function SummaryMenu({
  type,
  current,
  disabled,
  openOnClick = false,
  onChange,
  children,
}: {
  type?: CollectionPropertyType;
  current?: CollectionSummaryFunction;
  disabled: boolean;
  openOnClick?: boolean;
  onChange: (summary?: CollectionSummaryFunction) => void;
  children: ReactNode;
}) {
  const [opened, setOpened] = useState(false);
  return (
    <div
      className={classes.summaryMenuTarget}
      onClick={(event) => {
        if (
          !disabled &&
          openOnClick &&
          event.target instanceof HTMLElement &&
          event.target.closest(`.${classes.summaryButton}`)
        ) {
          setOpened(true);
        }
      }}
      onContextMenu={(event) => {
        if (disabled) return;
        event.preventDefault();
        setOpened(true);
      }}
    >
      {children}
      <Menu
        opened={opened}
        onChange={setOpened}
        position="bottom-start"
        shadow="sm"
      >
        <Menu.Target>
          <button
            type="button"
            className={classes.summaryMenuAnchor}
            tabIndex={-1}
            aria-hidden="true"
          />
        </Menu.Target>
        <Menu.Dropdown>
          <Menu.Label>Summarize</Menu.Label>
          {summaryOptions(type).map((summary) => (
            <Menu.Item
              key={summary.value}
              leftSection={
                current === summary.value ? <IconCheck size={14} /> : undefined
              }
              onClick={() => onChange(summary.value)}
            >
              {summary.label}
            </Menu.Item>
          ))}
          {current && (
            <>
              <Menu.Divider />
              <Menu.Item color="red" onClick={() => onChange(undefined)}>
                Remove summary
              </Menu.Item>
            </>
          )}
        </Menu.Dropdown>
      </Menu>
    </div>
  );
}

export function CollectionPage({ page }: { page: IPage }) {
  const navigate = useNavigate();
  const [treeData, setTreeData] = useAtom(treeDataAtom);
  const emit = useQueryEmit();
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
  const updateView = useUpdateCollectionView(collection?.id);
  const [widthOverrides, setWidthOverrides] = useState<Record<string, number>>(
    {},
  );
  const resizing = useRef<{
    key: string;
    pointerId: number;
    startX: number;
    startWidth: number;
  } | null>(null);
  const [draggedFieldKey, setDraggedFieldKey] = useState<string | null>(null);
  const [dragOverFieldKey, setDragOverFieldKey] = useState<string | null>(null);

  useEffect(() => {
    if (!viewId && collection?.views[0]) setViewId(collection.views[0].id);
  }, [collection, viewId]);

  useEffect(() => {
    if (!view) {
      setWidthOverrides({});
      return;
    }
    setWidthOverrides(
      Object.fromEntries(
        Object.entries(view.definition.columnConfig)
          .filter(([, config]) => typeof config.width === "number")
          .map(([key, config]) => [key, config.width!]),
      ),
    );
  }, [view]);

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
  const groupResults = firstResult?.groups ?? [];
  const displayItems = useMemo<CollectionDisplayItem[]>(() => {
    const group = view?.definition.group;
    if (!group || !firstResult?.groups) {
      return rows.map((row) => ({ kind: "row", key: row.pageId, row }));
    }
    const metadata = new Map(
      firstResult.groups.map((result) => [groupKey(result.key), result]),
    );
    const items: CollectionDisplayItem[] = [];
    let previous: string | undefined;
    for (const row of rows) {
      const cell = row.values[group.propertyId];
      const raw = cell?.state === "set" ? cell.value : null;
      const key = groupKey(raw);
      if (key !== previous) {
        items.push({
          kind: "group",
          key,
          group: metadata.get(key) ?? {
            key: raw,
            label: raw ?? "Empty",
            count: 0,
            summaries: [],
          },
        });
        previous = key;
      }
      items.push({ kind: "row", key: row.pageId, row });
    }
    return items;
  }, [firstResult?.groups, rows, view?.definition.group]);
  const columnWidths = visibleFields.map((field) => {
    const key = fieldConfigKey(field);
    const configured = widthOverrides[key];
    return configured ?? (field.kind === "title" ? 280 : 190);
  });
  const gridTemplate = columnWidths
    .map((width) => `${width}px`)
    .concat("44px")
    .join(" ");
  const gridWidth = columnWidths.reduce((sum, width) => sum + width, 44);

  const viewportRef = useRef<HTMLDivElement>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [scrollLeft, setScrollLeft] = useState(0);
  const [viewportHeight, setViewportHeight] = useState(560);
  const start = Math.max(0, Math.floor(scrollTop / ROW_HEIGHT) - OVERSCAN);
  const end = Math.min(
    displayItems.length,
    Math.ceil((scrollTop + viewportHeight) / ROW_HEIGHT) + OVERSCAN,
  );
  const canvasRows = displayItems.length + (rowsQuery.hasNextPage ? 1 : 0);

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
      end >= Math.max(0, displayItems.length - 10) &&
      rowsQuery.hasNextPage &&
      !rowsQuery.isFetchingNextPage
    ) {
      rowsQuery.fetchNextPage();
    }
  }, [
    displayItems.length,
    end,
    rowsQuery.hasNextPage,
    rowsQuery.isFetchingNextPage,
  ]);

  const beginColumnResize = (
    event: ReactPointerEvent<HTMLDivElement>,
    key: string,
    width: number,
  ) => {
    if (!collection?.permissions.canEdit || updateView.isPending) return;
    event.preventDefault();
    event.stopPropagation();
    event.currentTarget.setPointerCapture(event.pointerId);
    resizing.current = {
      key,
      pointerId: event.pointerId,
      startX: event.clientX,
      startWidth: width,
    };
  };

  const moveColumnResize = (event: ReactPointerEvent<HTMLDivElement>) => {
    const active = resizing.current;
    if (!active || active.pointerId !== event.pointerId) return;
    event.preventDefault();
    event.stopPropagation();
    const width = clampColumnWidth(
      active.startWidth + event.clientX - active.startX,
    );
    setWidthOverrides((current) => ({ ...current, [active.key]: width }));
  };

  const finishColumnResize = (event: ReactPointerEvent<HTMLDivElement>) => {
    const active = resizing.current;
    if (!active || active.pointerId !== event.pointerId || !view) return;
    event.preventDefault();
    event.stopPropagation();
    const width = clampColumnWidth(
      active.startWidth + event.clientX - active.startX,
    );
    resizing.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    setWidthOverrides((current) => ({ ...current, [active.key]: width }));
    if (width === view.definition.columnConfig[active.key]?.width) return;
    updateView.mutate({
      viewId: view.id,
      expectedRevision: view.revision,
      name: view.name,
      definition: {
        ...view.definition,
        columnConfig: {
          ...view.definition.columnConfig,
          [active.key]: {
            ...view.definition.columnConfig[active.key],
            width,
          },
        },
      },
    });
  };

  const beginColumnDrag = (
    event: ReactDragEvent<HTMLDivElement>,
    field: CollectionFieldReference,
  ) => {
    if (!collection?.permissions.canEdit || updateView.isPending) {
      event.preventDefault();
      return;
    }
    const key = fieldKey(field);
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData("text/plain", key);
    setDraggedFieldKey(key);
  };

  const moveColumn = (
    event: ReactDragEvent<HTMLDivElement>,
    target: CollectionFieldReference,
  ) => {
    if (!draggedFieldKey || !view || updateView.isPending) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "move";
    setDragOverFieldKey(fieldKey(target));
  };

  const finishColumnMove = (
    event: ReactDragEvent<HTMLDivElement>,
    target: CollectionFieldReference,
  ) => {
    event.preventDefault();
    if (!draggedFieldKey || !view || updateView.isPending) return;
    const from = view.definition.visibleColumns.findIndex(
      (field) => fieldKey(field) === draggedFieldKey,
    );
    const to = view.definition.visibleColumns.findIndex((field) =>
      sameField(field, target),
    );
    setDraggedFieldKey(null);
    setDragOverFieldKey(null);
    if (from < 0 || to < 0 || from === to) return;
    const visibleColumns = [...view.definition.visibleColumns];
    const [moved] = visibleColumns.splice(from, 1);
    visibleColumns.splice(to, 0, moved);
    updateView.mutate({
      viewId: view.id,
      expectedRevision: view.revision,
      name: view.name,
      definition: { ...view.definition, visibleColumns },
    });
  };

  const cycleColumnSort = (field: CollectionFieldReference) => {
    if (!view || updateView.isPending) return;
    const current = view.definition.sorts;
    const index = current.findIndex((sort) => sameField(sort.field, field));
    const existing = index >= 0 ? current[index] : undefined;
    const remaining = current.filter((_, sortIndex) => sortIndex !== index);
    const sorts =
      existing?.direction === "desc"
        ? remaining
        : [
            {
              field,
              direction: existing?.direction === "asc" ? "desc" : "asc",
            } as const,
            ...remaining,
          ].slice(0, 3);
    updateView.mutate({
      viewId: view.id,
      expectedRevision: view.revision,
      name: view.name,
      definition: { ...view.definition, sorts },
    });
  };

  const setColumnSummary = (
    field: CollectionFieldReference,
    summary?: CollectionSummaryFunction,
  ) => {
    if (!view || updateView.isPending) return;
    const remaining = view.definition.summaries.filter(
      (candidate) => !sameField(candidate.field, field),
    );
    updateView.mutate({
      viewId: view.id,
      expectedRevision: view.revision,
      name: view.name,
      definition: {
        ...view.definition,
        summaries: summary
          ? [...remaining, { field, function: summary }]
          : remaining,
      },
    });
  };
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
    const tree = new SimpleTree<SpaceTreeNode>(treeData);
    const node = tree.find(page.id);
    if (node) {
      tree.drop({ id: page.id });
      setTreeData(tree.data);
      invalidateOnDeletePage(page.id);
      setTimeout(() => {
        emit({
          operation: "deleteTreeNode",
          spaceId: page.spaceId,
          payload: { node: node.data },
        });
      }, 50);
    }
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
        </Group>
        <Group gap="xs">
          <Text size="sm" c="dimmed">
            {total.toLocaleString()} {total === 1 ? "record" : "records"}
          </Text>
          {collection.permissions.canEdit && (
            <>
              <Menu position="bottom-start" shadow="sm">
                <Menu.Target>
                  <Button
                    variant="default"
                    leftSection={<IconTableColumn size={16} />}
                  >
                    Property
                  </Button>
                </Menu.Target>
                <Menu.Dropdown>
                  <Menu.Item
                    onClick={() => {
                      setEditingProperty(undefined);
                      fieldActions.open();
                    }}
                  >
                    Add property
                  </Menu.Item>
                  {collection.properties.length > 0 && <Menu.Divider />}
                  {collection.properties.map((item) => (
                    <Menu.Item
                      key={item.id}
                      onClick={() => {
                        setEditingProperty(item);
                        fieldActions.open();
                      }}
                    >
                      Edit {item.name}
                    </Menu.Item>
                  ))}
                </Menu.Dropdown>
              </Menu>
              <Button
                leftSection={<IconPlus size={16} />}
                loading={createRecord.isPending}
                onClick={addRecord}
              >
                New record
              </Button>
              <Menu position="bottom-end" shadow="sm">
                <Menu.Target>
                  <ActionIcon
                    variant="default"
                    size={36}
                    aria-label="Collection actions"
                  >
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

      <div
        className={classes.tableFrame}
        role="grid"
        aria-rowcount={
          total +
          groupResults.length +
          1 +
          (view.definition.summaries.length > 0 ? 1 : 0)
        }
      >
        <div
          ref={viewportRef}
          className={classes.viewport}
          onScroll={(event) => {
            setScrollTop(event.currentTarget.scrollTop);
            setScrollLeft(event.currentTarget.scrollLeft);
          }}
        >
          <div
            className={classes.headerRow}
            role="row"
            style={{ gridTemplateColumns: gridTemplate, width: gridWidth }}
          >
            {visibleFields.map((field, index) => {
              const property =
                field.kind === "property"
                  ? properties.get(field.propertyId)
                  : undefined;
              const label = field.kind === "title" ? "Title" : property?.name;
              const sortIndex = view.definition.sorts.findIndex((sort) =>
                sameField(sort.field, field),
              );
              const sort =
                sortIndex >= 0 ? view.definition.sorts[sortIndex] : undefined;
              const configKey = fieldConfigKey(field);
              return (
                <div
                  className={`${classes.headerCell} ${
                    dragOverFieldKey === fieldKey(field)
                      ? classes.headerCellDragOver
                      : ""
                  }`}
                  role="columnheader"
                  draggable={collection.permissions.canEdit}
                  onDragStart={(event) => beginColumnDrag(event, field)}
                  onDragOver={(event) => moveColumn(event, field)}
                  onDrop={(event) => finishColumnMove(event, field)}
                  onDragEnd={() => {
                    setDraggedFieldKey(null);
                    setDragOverFieldKey(null);
                  }}
                  aria-sort={
                    sort?.direction === "asc"
                      ? "ascending"
                      : sort?.direction === "desc"
                        ? "descending"
                        : "none"
                  }
                  key={fieldKey(field)}
                >
                  <SummaryMenu
                    type={property?.type}
                    current={
                      view.definition.summaries.find((summary) =>
                        sameField(summary.field, field),
                      )?.function
                    }
                    disabled={
                      !collection.permissions.canEdit || updateView.isPending
                    }
                    onChange={(summary) => setColumnSummary(field, summary)}
                  >
                    <button
                      type="button"
                      className={classes.sortButton}
                      disabled={updateView.isPending}
                      title={`${label}: click to sort; right-click to summarize`}
                      onClick={() => cycleColumnSort(field)}
                    >
                      <span className={classes.headerLabel}>{label}</span>
                      {sort?.direction === "asc" && <IconArrowUp size={14} />}
                      {sort?.direction === "desc" && (
                        <IconArrowDown size={14} />
                      )}
                      {sort && view.definition.sorts.length > 1 && (
                        <span className={classes.sortPriority}>
                          {sortIndex + 1}
                        </span>
                      )}
                    </button>
                  </SummaryMenu>
                  {property && collection.permissions.canEdit && (
                    <ActionIcon
                      variant="subtle"
                      color="gray"
                      size="xs"
                      className={classes.fieldEditButton}
                      aria-label={`Edit property ${property.name}`}
                      onClick={() => {
                        setEditingProperty(property);
                        fieldActions.open();
                      }}
                    >
                      <IconPencil size={13} />
                    </ActionIcon>
                  )}
                  {collection.permissions.canEdit && (
                    <div
                      className={classes.columnResizeHandle}
                      role="separator"
                      aria-orientation="vertical"
                      aria-label={`Resize ${label} column`}
                      onPointerDown={(event) =>
                        beginColumnResize(event, configKey, columnWidths[index])
                      }
                      onPointerMove={moveColumnResize}
                      onPointerUp={finishColumnResize}
                      onPointerCancel={finishColumnResize}
                    />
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
                const item = displayItems[index];
                if (!item) {
                  return (
                    <div
                      key={`loading-${index}`}
                      className={classes.loadingRow}
                      style={{ top: index * ROW_HEIGHT }}
                    />
                  );
                }
                if (item.kind === "group") {
                  return (
                    <div
                      key={item.key}
                      className={classes.groupRow}
                      role="row"
                      aria-label={`${item.group.label} group, ${item.group.count} records`}
                      style={{
                        top: index * ROW_HEIGHT,
                        gridTemplateColumns: gridTemplate,
                        width: gridWidth,
                      }}
                    >
                      {visibleFields.map((field, fieldIndex) => {
                        const property =
                          field.kind === "property"
                            ? properties.get(field.propertyId)
                            : undefined;
                        const configured = view.definition.summaries.find(
                          (summary) => sameField(summary.field, field),
                        );
                        const result = item.group.summaries.find((summary) =>
                          sameField(summary.field, field),
                        );
                        return (
                          <div
                            className={classes.groupCell}
                            role="gridcell"
                            key={fieldKey(field)}
                          >
                            {fieldIndex === 0 ? (
                              <>
                                <strong>{item.group.label}</strong>
                                <span>
                                  {item.group.count.toLocaleString()}{" "}
                                  {item.group.count === 1
                                    ? "record"
                                    : "records"}
                                </span>
                              </>
                            ) : configured ? (
                              <>
                                <span>
                                  {SUMMARY_LABELS.get(configured.function)}
                                </span>
                                <strong>
                                  {formatSummary(result, property)}
                                </strong>
                              </>
                            ) : null}
                          </div>
                        );
                      })}
                      <div className={classes.groupCell} role="gridcell" />
                    </div>
                  );
                }
                const row = item.row;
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
        {view.definition.summaries.length > 0 && (
          <div
            className={classes.summaryViewport}
            aria-label="Column summaries"
          >
            <div
              className={classes.summaryRow}
              role="row"
              aria-rowindex={total + 2}
              style={{
                gridTemplateColumns: gridTemplate,
                width: gridWidth,
                transform: `translateX(${-scrollLeft}px)`,
              }}
            >
              {visibleFields.map((field) => {
                const property =
                  field.kind === "property"
                    ? properties.get(field.propertyId)
                    : undefined;
                const configured = view.definition.summaries.find((summary) =>
                  sameField(summary.field, field),
                );
                const result = firstResult?.summaries.find((summary) =>
                  sameField(summary.field, field),
                );
                return (
                  <div
                    className={classes.summaryCell}
                    role="gridcell"
                    key={fieldKey(field)}
                  >
                    <SummaryMenu
                      type={property?.type}
                      current={configured?.function}
                      openOnClick
                      disabled={
                        !collection.permissions.canEdit || updateView.isPending
                      }
                      onChange={(summary) => setColumnSummary(field, summary)}
                    >
                      <button
                        type="button"
                        className={classes.summaryButton}
                        disabled={
                          !collection.permissions.canEdit ||
                          updateView.isPending
                        }
                      >
                        {configured ? (
                          <>
                            <span>
                              {SUMMARY_LABELS.get(configured.function)}
                            </span>
                            <strong>{formatSummary(result, property)}</strong>
                          </>
                        ) : (
                          <span>+ Summary</span>
                        )}
                      </button>
                    </SummaryMenu>
                  </div>
                );
              })}
              <div className={classes.summaryCell} role="gridcell" />
            </div>
          </div>
        )}
      </div>

      <FieldModal
        collection={collection}
        property={editingProperty}
        view={view}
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
