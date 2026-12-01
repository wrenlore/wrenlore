import {
  ActionIcon,
  Button,
  Group,
  Modal,
  MultiSelect,
  Select,
  Stack,
  Text,
  TextInput,
  NumberInput,
} from "@mantine/core";
import { IconPlus, IconTrash } from "@tabler/icons-react";
import { useEffect, useMemo, useState } from "react";
import type {
  CollectionFieldReference,
  CollectionFilter,
  CollectionInfo,
  CollectionSort,
  CollectionView,
} from "../types/collection.types";
import { useUpdateCollectionView } from "../queries/collection-query";

const operators = [
  { value: "equals", label: "is" },
  { value: "not_equals", label: "is not" },
  { value: "contains", label: "contains" },
  { value: "starts_with", label: "starts with" },
  { value: "greater_than", label: "is greater than" },
  { value: "greater_than_or_equal", label: "is at least" },
  { value: "less_than", label: "is less than" },
  { value: "less_than_or_equal", label: "is at most" },
  { value: "is_empty", label: "is empty" },
  { value: "is_not_empty", label: "is not empty" },
];

function fieldKey(field: CollectionFieldReference) {
  return field.kind === "title" ? "title" : `property:${field.propertyId}`;
}

function parseField(value: string): CollectionFieldReference {
  return value === "title"
    ? { kind: "title" }
    : { kind: "property", propertyId: value.replace("property:", "") };
}

interface ViewSettingsProps {
  collection: CollectionInfo;
  view: CollectionView;
  opened: boolean;
  onClose: () => void;
}

export function ViewSettings({
  collection,
  view,
  opened,
  onClose,
}: ViewSettingsProps) {
  const [name, setName] = useState(view.name);
  const [visible, setVisible] = useState<string[]>([]);
  const [filters, setFilters] = useState<CollectionFilter[]>([]);
  const [sorts, setSorts] = useState<CollectionSort[]>([]);
  const [group, setGroup] = useState<string | null>(null);
  const [columnWidths, setColumnWidths] = useState<Record<string, number>>({});
  const mutation = useUpdateCollectionView(collection.id);

  const fields = useMemo(
    () => [
      { value: "title", label: "Title" },
      ...collection.properties.map((property) => ({
        value: `property:${property.id}`,
        label: property.name,
      })),
    ],
    [collection.properties],
  );
  const groupFields = collection.properties
    .filter(
      (property) => property.type === "select" || property.type === "status",
    )
    .map((property) => ({
      value: `property:${property.id}`,
      label: property.name,
    }));

  useEffect(() => {
    setName(view.name);
    setVisible(view.definition.visibleColumns.map(fieldKey));
    setFilters(view.definition.filters);
    setSorts(view.definition.sorts);
    setGroup(view.definition.group ? fieldKey(view.definition.group) : null);
    setColumnWidths(
      Object.fromEntries(
        Object.entries(view.definition.columnConfig)
          .filter(([, config]) => typeof config.width === "number")
          .map(([key, config]) => [key, config.width!]),
      ),
    );
  }, [view, opened]);

  const save = async () => {
    const visibleWithTitle = visible.includes("title")
      ? visible
      : ["title", ...visible];
    await mutation.mutateAsync({
      viewId: view.id,
      expectedRevision: view.revision,
      name: name.trim() || "Table",
      definition: {
        ...view.definition,
        visibleColumns: visibleWithTitle.map(parseField),
        columnConfig: Object.fromEntries(
          visibleWithTitle.map((key) => [
            key,
            {
              width: Math.min(
                800,
                Math.max(
                  80,
                  columnWidths[key] ?? (key === "title" ? 280 : 190),
                ),
              ),
            },
          ]),
        ),
        filters,
        sorts,
        ...(group
          ? {
              group: parseField(group) as {
                kind: "property";
                propertyId: string;
              },
            }
          : { group: undefined }),
      },
    });
    onClose();
  };

  const updateFilter = (index: number, patch: Partial<CollectionFilter>) => {
    setFilters((current) =>
      current.map((filter, itemIndex) =>
        itemIndex === index ? { ...filter, ...patch } : filter,
      ),
    );
  };

  return (
    <Modal
      opened={opened}
      onClose={onClose}
      title="Table view"
      size="lg"
      centered
    >
      <Stack gap="lg">
        <TextInput
          label="View name"
          value={name}
          onChange={(event) => setName(event.currentTarget.value)}
        />
        <MultiSelect
          label="Columns"
          data={fields}
          value={visible}
          searchable
          onChange={(values) =>
            setVisible(values.includes("title") ? values : ["title", ...values])
          }
        />
        <Stack gap="xs">
          <Text size="sm" fw={500}>
            Column widths
          </Text>
          {visible.map((key) => (
            <NumberInput
              key={key}
              label={fields.find((field) => field.value === key)?.label ?? key}
              value={columnWidths[key] ?? (key === "title" ? 280 : 190)}
              min={80}
              max={800}
              suffix=" px"
              onChange={(value) =>
                typeof value === "number" &&
                setColumnWidths((current) => ({ ...current, [key]: value }))
              }
            />
          ))}
        </Stack>
        <Stack gap="xs">
          <Group justify="space-between">
            <Text size="sm" fw={500}>
              Filters
            </Text>
            <Button
              variant="subtle"
              size="xs"
              leftSection={<IconPlus size={14} />}
              disabled={filters.length >= 20}
              onClick={() =>
                setFilters((current) => [
                  ...current,
                  { field: { kind: "title" }, operator: "contains", value: "" },
                ])
              }
            >
              Add filter
            </Button>
          </Group>
          {filters.length === 0 && (
            <Text size="sm" c="dimmed">
              No filters. All accessible records are included.
            </Text>
          )}
          {filters.map((filter, index) => {
            const unary =
              filter.operator === "is_empty" ||
              filter.operator === "is_not_empty";
            return (
              <Group key={index} wrap="nowrap" align="end">
                <Select
                  label={index === 0 ? "Field" : undefined}
                  data={fields}
                  value={fieldKey(filter.field)}
                  onChange={(value) =>
                    value && updateFilter(index, { field: parseField(value) })
                  }
                  flex={1}
                />
                <Select
                  label={index === 0 ? "Condition" : undefined}
                  data={operators}
                  value={filter.operator}
                  onChange={(value) =>
                    value &&
                    updateFilter(index, {
                      operator: value as CollectionFilter["operator"],
                      ...(value === "is_empty" || value === "is_not_empty"
                        ? { value: undefined }
                        : filter.value === undefined
                          ? { value: "" }
                          : {}),
                    })
                  }
                  flex={1}
                />
                <TextInput
                  label={index === 0 ? "Value" : undefined}
                  value={unary ? "" : String(filter.value ?? "")}
                  disabled={unary}
                  onChange={(event) =>
                    updateFilter(index, { value: event.currentTarget.value })
                  }
                  flex={1}
                />
                <ActionIcon
                  variant="subtle"
                  color="gray"
                  aria-label="Remove filter"
                  onClick={() =>
                    setFilters((current) =>
                      current.filter((_, i) => i !== index),
                    )
                  }
                >
                  <IconTrash size={16} />
                </ActionIcon>
              </Group>
            );
          })}
        </Stack>
        <Stack gap="xs">
          <Group justify="space-between">
            <Text size="sm" fw={500}>
              Sorts
            </Text>
            <Button
              variant="subtle"
              size="xs"
              leftSection={<IconPlus size={14} />}
              disabled={sorts.length >= 3}
              onClick={() =>
                setSorts((current) => [
                  ...current,
                  { field: { kind: "title" }, direction: "asc" },
                ])
              }
            >
              Add sort
            </Button>
          </Group>
          {sorts.length === 0 && (
            <Text size="sm" c="dimmed">
              Records use their Collection order.
            </Text>
          )}
          {sorts.map((sort, index) => (
            <Group key={index} wrap="nowrap">
              <Select
                data={fields}
                value={fieldKey(sort.field)}
                onChange={(value) =>
                  value &&
                  setSorts((current) =>
                    current.map((item, i) =>
                      i === index
                        ? { ...item, field: parseField(value) }
                        : item,
                    ),
                  )
                }
                flex={1}
              />
              <Select
                data={[
                  { value: "asc", label: "Ascending" },
                  { value: "desc", label: "Descending" },
                ]}
                value={sort.direction}
                onChange={(value) =>
                  value &&
                  setSorts((current) =>
                    current.map((item, i) =>
                      i === index
                        ? { ...item, direction: value as "asc" | "desc" }
                        : item,
                    ),
                  )
                }
                flex={1}
              />
              <ActionIcon
                variant="subtle"
                color="gray"
                aria-label="Remove sort"
                onClick={() =>
                  setSorts((current) => current.filter((_, i) => i !== index))
                }
              >
                <IconTrash size={16} />
              </ActionIcon>
            </Group>
          ))}
        </Stack>
        <Select
          label="Group"
          description="Grouping is available for Select and Status properties."
          data={groupFields}
          value={group}
          clearable
          searchable
          onChange={setGroup}
        />
        <Group justify="end">
          <Button variant="default" onClick={onClose}>
            Cancel
          </Button>
          <Button loading={mutation.isPending} onClick={save}>
            Save view
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}
