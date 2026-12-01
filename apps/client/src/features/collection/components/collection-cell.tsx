import { ActionIcon, Select, TextInput, Tooltip } from "@mantine/core";
import { IconExternalLink, IconX } from "@tabler/icons-react";
import { useEffect, useRef, useState } from "react";
import { Link } from "react-router";
import { buildPageUrl } from "@/features/page/page.utils";
import type {
  CollectionCellState,
  CollectionInfo,
  CollectionProperty,
  CollectionResultRow,
} from "../types/collection.types";
import {
  useSetCollectionTitle,
  useSetCollectionValue,
} from "../queries/collection-query";
import classes from "./collection.module.css";
import { formatCollectionNumber } from "./collection-format";

function currentValue(cell: CollectionCellState | undefined) {
  return cell?.state === "set" ? cell.value : "";
}

interface TitleCellProps {
  collection: CollectionInfo;
  row: CollectionResultRow;
  spaceSlug: string;
}

export function TitleCell({ collection, row, spaceSlug }: TitleCellProps) {
  const [value, setValue] = useState(row.title);
  const skipNextCommit = useRef(false);
  const titleMutation = useSetCollectionTitle(collection.id);

  useEffect(() => setValue(row.title), [row.title]);

  const commit = () => {
    if (skipNextCommit.current) {
      skipNextCommit.current = false;
      return;
    }
    if (value === row.title) return;
    titleMutation.mutate({
      collectionId: collection.id,
      recordPageId: row.pageId,
      title: value,
      expectedRevision: row.titleRevision,
    });
  };

  return (
    <div className={classes.titleCell}>
      <TextInput
        variant="unstyled"
        value={value}
        disabled={!row.canEdit || titleMutation.isPending}
        aria-label="Record title"
        onChange={(event) => setValue(event.currentTarget.value)}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === "Enter") event.currentTarget.blur();
          if (event.key === "Escape") {
            skipNextCommit.current = true;
            setValue(row.title);
            event.currentTarget.blur();
          }
        }}
      />
      <Tooltip label="Open record">
        <ActionIcon
          component={Link}
          to={buildPageUrl(spaceSlug, row.slugId, row.title)}
          variant="subtle"
          color="gray"
          size="sm"
          aria-label={`Open ${row.title || "record"}`}
        >
          <IconExternalLink size={15} />
        </ActionIcon>
      </Tooltip>
    </div>
  );
}

interface ValueCellProps {
  collection: CollectionInfo;
  property: CollectionProperty;
  row: CollectionResultRow;
}

export function ValueCell({ collection, property, row }: ValueCellProps) {
  const cell = row.values[property.id];
  const initial = currentValue(cell);
  const [value, setValue] = useState(initial);
  const [focused, setFocused] = useState(false);
  const skipNextCommit = useRef(false);
  const mutation = useSetCollectionValue(collection.id);
  const expectedRevision = cell?.revision ?? 0;

  useEffect(() => setValue(initial), [initial]);

  const save = (next = value, clear = false) => {
    if (!clear && next === initial) return;
    mutation.mutate({
      collectionId: collection.id,
      recordPageId: row.pageId,
      propertyId: property.id,
      expectedRevision,
      ...(clear ? { clear: true } : { value: next }),
    });
  };

  const disabled = !row.canEdit || mutation.isPending;
  const clearButton =
    cell?.state === "set" ? (
      <Tooltip label="Clear value">
        <ActionIcon
          variant="subtle"
          color="gray"
          size="sm"
          aria-label={`Clear ${property.name}`}
          className={classes.clearValueButton}
          disabled={disabled}
          onClick={() => save("", true)}
        >
          <IconX size={14} />
        </ActionIcon>
      </Tooltip>
    ) : undefined;

  if (property.type === "select" || property.type === "status") {
    const data = property.options.map((option) => ({
      value: option.id,
      label: option.archivedAt ? `${option.name} (archived)` : option.name,
      disabled: Boolean(option.archivedAt),
    }));
    return (
      <Select
        variant="unstyled"
        searchable
        clearable
        className={classes.collectionSelect}
        data={data}
        value={cell?.state === "set" ? cell.value : null}
        disabled={disabled}
        aria-label={property.name}
        placeholder="Empty"
        onChange={(next) => save(next ?? "", next === null)}
        onKeyDown={(event) => {
          if (event.key === "Escape") event.currentTarget.blur();
        }}
      />
    );
  }

  if (property.type === "person") {
    const data = collection.people.map((person) => ({
      value: person.id,
      label: person.name || person.email,
    }));
    return (
      <Select
        variant="unstyled"
        searchable
        clearable
        className={classes.collectionSelect}
        data={data}
        value={cell?.state === "set" ? cell.value : null}
        disabled={disabled}
        aria-label={property.name}
        placeholder="Empty"
        onChange={(next) => save(next ?? "", next === null)}
        onKeyDown={(event) => {
          if (event.key === "Escape") event.currentTarget.blur();
        }}
      />
    );
  }

  return (
    <TextInput
      variant="unstyled"
      type={property.type === "date" ? "date" : "text"}
      inputMode={property.type === "number" ? "decimal" : undefined}
      value={
        property.type === "number" && !focused
          ? formatCollectionNumber(value, property.config)
          : value
      }
      disabled={disabled}
      aria-label={property.name}
      placeholder={cell?.state === "cleared" ? "Cleared" : "Empty"}
      rightSection={clearButton}
      className={property.type === "number" ? classes.numberInput : undefined}
      onFocus={() => setFocused(true)}
      onChange={(event) => setValue(event.currentTarget.value)}
      onBlur={() => {
        setFocused(false);
        if (skipNextCommit.current) {
          skipNextCommit.current = false;
          return;
        }
        save(value, property.type !== "text" && value === "");
      }}
      onKeyDown={(event) => {
        if (event.key === "Enter") event.currentTarget.blur();
        if (event.key === "Escape") {
          skipNextCommit.current = true;
          setValue(initial);
          event.currentTarget.blur();
        }
      }}
    />
  );
}
