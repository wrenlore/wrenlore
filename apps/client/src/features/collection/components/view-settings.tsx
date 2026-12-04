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
} from "@mantine/core";
import { IconPlus, IconTrash } from "@tabler/icons-react";
import { useEffect, useMemo, useState } from "react";
import type {
  CollectionFieldReference,
  CollectionFilter,
  CollectionInfo,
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
  const [group, setGroup] = useState<string | null>(null);
  const [defaults, setDefaults] = useState<
    Record<string, string | number | null>
  >({});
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
    setGroup(view.definition.group ? fieldKey(view.definition.group) : null);
    setDefaults(view.definition.creationDefaults ?? {});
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
            view.definition.columnConfig[key] ?? {
              width: key === "title" ? 280 : 190,
            },
          ]),
        ),
        filters,
        creationDefaults: defaults,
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
        <Select
          label="Group"
          description="Grouping is available for Select and Status properties."
          data={groupFields}
          value={group}
          clearable
          searchable
          onChange={setGroup}
        />
        <Stack gap="xs">
          <Text size="sm" fw={500}>
            New-record defaults
          </Text>
          {Object.keys(defaults).length === 0 && (
            <Text size="sm" c="dimmed">
              No defaults. New records start with empty values.
            </Text>
          )}
          {Object.entries(defaults).map(([propertyId, value]) => {
            const property = collection.properties.find(
              (item) => item.id === propertyId,
            );
            const hidden = !visible.includes(`property:${propertyId}`);
            const option = property?.options.find(
              (item) => item.id === String(value),
            );
            return (
              <Group key={propertyId} wrap="nowrap" align="center">
                <Text size="sm" flex={1}>
                  {property?.name ?? "Unknown property"}
                  {hidden ? " (hidden)" : ""}
                </Text>
                <Text size="sm" c="dimmed" lineClamp={1}>
                  {option?.name ??
                    (value === null || value === ""
                      ? "empty"
                      : String(value))}
                </Text>
                <ActionIcon
                  variant="subtle"
                  color="gray"
                  aria-label={`Clear default for ${property?.name ?? propertyId}`}
                  onClick={() =>
                    setDefaults((current) => {
                      const next = { ...current };
                      delete next[propertyId];
                      return next;
                    })
                  }
                >
                  <IconTrash size={16} />
                </ActionIcon>
              </Group>
            );
          })}
          {Object.keys(defaults).length > 0 && (
            <Text size="xs" c="dimmed">
              Defaults apply to new records even when the property is hidden.
              Clear one to stop referencing that property.
            </Text>
          )}
        </Stack>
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
