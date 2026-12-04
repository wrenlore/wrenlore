import {
  Alert,
  Button,
  Group,
  Modal,
  Select,
  Stack,
  Text,
  TextInput,
} from "@mantine/core";
import { useEffect, useState } from "react";
import type {
  CollectionInfo,
  CollectionProperty,
  CollectionPropertyType,
  CollectionView,
} from "../types/collection.types";
import {
  useArchiveCollectionProperty,
  useCreateCollectionOption,
  useCreateCollectionProperty,
  useUpdateCollectionProperty,
} from "../queries/collection-query";
import {
  describePropertyReference,
  parsePropertyInUseError,
  type PropertyInUseError,
} from "./property-in-use";

const numberScales = [
  { value: "auto", label: "Auto" },
  { value: "0", label: "0" },
  { value: "1", label: "1" },
  { value: "2", label: "2" },
  { value: "3", label: "3" },
  { value: "4", label: "4" },
  { value: "6", label: "6" },
];

const propertyTypes: Array<{ value: CollectionPropertyType; label: string }> = [
  { value: "text", label: "Text" },
  { value: "number", label: "Number" },
  { value: "select", label: "Select" },
  { value: "status", label: "Status" },
  { value: "date", label: "Date" },
  { value: "person", label: "Person" },
];

interface FieldModalProps {
  collection: CollectionInfo;
  property?: CollectionProperty;
  view?: CollectionView;
  opened: boolean;
  onClose: () => void;
}

export function FieldModal({
  collection,
  property,
  view,
  opened,
  onClose,
}: FieldModalProps) {
  const [name, setName] = useState(property?.name ?? "");
  const [type, setType] = useState<CollectionPropertyType>("text");
  const [optionName, setOptionName] = useState("");
  const [numberScale, setNumberScale] = useState("auto");
  const [inUse, setInUse] = useState<PropertyInUseError | null>(null);
  const createProperty = useCreateCollectionProperty(collection.id);
  const updateProperty = useUpdateCollectionProperty(collection.id);
  const archiveProperty = useArchiveCollectionProperty(collection.id);
  const createOption = useCreateCollectionOption(collection.id);

  useEffect(() => {
    setName(property?.name ?? "");
    setType(property?.type ?? "text");
    setOptionName("");
    setInUse(null);
    setNumberScale(
      typeof property?.config.scale === "number"
        ? String(property.config.scale)
        : "auto",
    );
  }, [property, opened]);

  const save = async () => {
    if (!name.trim()) return;
    const effectiveType = property?.type ?? type;
    const numberConfig = {
      format: "plain",
      ...(numberScale === "auto" ? {} : { scale: Number(numberScale) }),
    };
    if (property) {
      await updateProperty.mutateAsync({
        propertyId: property.id,
        expectedRevision: property.revision,
        name: name.trim(),
        ...(effectiveType === "number" ? { config: numberConfig } : {}),
      });
    } else {
      await createProperty.mutateAsync({
        collectionId: collection.id,
        expectedSchemaRevision: collection.schemaRevision,
        name: name.trim(),
        type,
        ...(type === "number" ? { config: numberConfig } : {}),
        ...(type === "person" ? { config: { allowMultiple: false } } : {}),
        ...(view
          ? { viewId: view.id, expectedViewRevision: view.revision }
          : {}),
      });
    }
    onClose();
  };

  const addOption = async () => {
    if (!property || !optionName.trim()) return;
    await createOption.mutateAsync({
      propertyId: property.id,
      expectedPropertyRevision: property.revision,
      name: optionName.trim(),
      ...(property.type === "status"
        ? { statusGroup: "not_started" as const }
        : {}),
    });
    setOptionName("");
  };

  const archive = async () => {
    if (!property) return;
    setInUse(null);
    try {
      await archiveProperty.mutateAsync({
        propertyId: property.id,
        expectedRevision: property.revision,
      });
      onClose();
    } catch (error) {
      const inUseError = parsePropertyInUseError(error, collection.views);
      if (inUseError) setInUse(inUseError);
    }
  };

  const pending =
    createProperty.isPending ||
    updateProperty.isPending ||
    archiveProperty.isPending ||
    createOption.isPending;

  return (
    <Modal
      opened={opened}
      onClose={onClose}
      title={property ? `Edit ${property.name}` : "Add property"}
      centered
    >
      <Stack gap="md">
        {inUse && property && (
          <Alert color="yellow" title="Property still in use" radius="sm">
            <Stack gap={4}>
              {inUse.references.map((reference) => (
                <Text key={`${reference.viewId}:${reference.kind}`} size="sm">
                  {describePropertyReference(
                    property.name,
                    inUse.viewNames[reference.viewId] ?? "a view",
                    reference.kind,
                  )}
                </Text>
              ))}
              {inUse.references.some(
                (reference) => reference.kind === "creationDefault",
              ) && (
                <Text size="xs" c="dimmed">
                  Open the view settings for that view and clear the
                  new-record default, then try archiving again.
                </Text>
              )}
            </Stack>
          </Alert>
        )}
        <TextInput
          label="Name"
          value={name}
          maxLength={255}
          onChange={(event) => setName(event.currentTarget.value)}
          autoFocus
        />
        <Select
          label="Type"
          data={propertyTypes}
          value={property?.type ?? type}
          disabled={Boolean(property)}
          onChange={(value) => setType(value as CollectionPropertyType)}
          description={
            property
              ? "A property type cannot be changed after creation."
              : undefined
          }
        />
        {(property?.type ?? type) === "number" && (
          <Select
            label="Decimal places"
            data={numberScales}
            value={numberScale}
            allowDeselect={false}
            onChange={(value) => setNumberScale(value ?? "auto")}
            description="Display formatting only; the stored value stays exact."
          />
        )}
        {property &&
          (property.type === "select" || property.type === "status") && (
            <Stack gap="xs">
              <Text fw={500} size="sm">
                Options
              </Text>
              {property.options.map((option) => (
                <Text
                  key={option.id}
                  size="sm"
                  c={option.archivedAt ? "dimmed" : undefined}
                >
                  {option.name}
                  {option.archivedAt ? " (archived)" : ""}
                </Text>
              ))}
              <Group align="end" wrap="nowrap">
                <TextInput
                  label="New option"
                  value={optionName}
                  onChange={(event) => setOptionName(event.currentTarget.value)}
                  flex={1}
                />
                <Button
                  variant="default"
                  disabled={!optionName.trim()}
                  loading={createOption.isPending}
                  onClick={addOption}
                >
                  Add
                </Button>
              </Group>
            </Stack>
          )}
        <Group justify="space-between">
          {property ? (
            <Button
              variant="subtle"
              color="red"
              loading={archiveProperty.isPending}
              onClick={archive}
            >
              Archive property
            </Button>
          ) : (
            <span />
          )}
          <Group>
            <Button variant="default" onClick={onClose}>
              Cancel
            </Button>
            <Button disabled={!name.trim()} loading={pending} onClick={save}>
              Save
            </Button>
          </Group>
        </Group>
      </Stack>
    </Modal>
  );
}
