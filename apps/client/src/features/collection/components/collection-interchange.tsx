import {
  Alert,
  Button,
  FileInput,
  Group,
  List,
  Modal,
  SegmentedControl,
  Stack,
  Text,
} from "@mantine/core";
import { notifications } from "@mantine/notifications";
import { useState } from "react";
import { saveAs } from "file-saver";
import type { CollectionInfo } from "../types/collection.types";
import {
  commitCollectionImport,
  exportCollectionArchive,
  exportCollectionCsv,
  previewCollectionArchive,
  previewCollectionCsv,
} from "../services/collection-service";

interface Preview {
  stageId: string;
  expectedSchemaRevision: number;
  valid: boolean;
  recordCount: number;
  issues: Array<{
    row?: number;
    column?: string;
    severity: "warning" | "error";
    message: string;
  }>;
  lossReport: string[];
}

interface CollectionInterchangeProps {
  collection: CollectionInfo;
  opened: boolean;
  onClose: () => void;
}

export function CollectionInterchange({
  collection,
  opened,
  onClose,
}: CollectionInterchangeProps) {
  const [mode, setMode] = useState<"csv" | "canonical">("csv");
  const [preview, setPreview] = useState<Preview | null>(null);
  const [busy, setBusy] = useState(false);

  const exportFile = async () => {
    setBusy(true);
    try {
      if (mode === "csv") {
        const result = await exportCollectionCsv(collection.id);
        saveAs(
          new Blob([result.csv], { type: "text/csv;charset=utf-8" }),
          result.fileName,
        );
        notifications.show({
          message: `CSV exported. ${result.lossReport.length} known loss conditions reported.`,
        });
      } else {
        const archive = await exportCollectionArchive(collection.id);
        const fileName = `${(collection.page.title || "collection").replace(/[^a-z0-9._-]+/gi, "-")}.wrenlore-collection.json`;
        saveAs(
          new Blob([JSON.stringify(archive, null, 2)], {
            type: "application/json;charset=utf-8",
          }),
          fileName,
        );
      }
    } finally {
      setBusy(false);
    }
  };

  const inspectFile = async (file: File | null) => {
    if (!file) return;
    setBusy(true);
    setPreview(null);
    try {
      const source = await file.text();
      const archive = mode === "canonical" ? JSON.parse(source) : undefined;
      const result =
        mode === "csv"
          ? await previewCollectionCsv(collection.id, source)
          : await previewCollectionArchive({
              spaceId: collection.spaceId,
              archive,
              expectedSchemaRevision: archive?.collection?.schemaRevision,
            });
      setPreview(result);
    } catch (error) {
      notifications.show({
        color: "red",
        message:
          (error as { response?: { data?: { message?: string } } }).response
            ?.data?.message || "The file could not be previewed.",
      });
    } finally {
      setBusy(false);
    }
  };

  const commit = async () => {
    if (!preview) return;
    setBusy(true);
    try {
      await commitCollectionImport({
        stageId: preview.stageId,
        expectedSchemaRevision: preview.expectedSchemaRevision,
      });
      notifications.show({
        message: `${preview.recordCount} records imported.`,
      });
      setPreview(null);
      onClose();
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      opened={opened}
      onClose={onClose}
      title="Import and export"
      size="lg"
    >
      <Stack>
        <SegmentedControl
          value={mode}
          onChange={(value) => {
            setMode(value as "csv" | "canonical");
            setPreview(null);
          }}
          data={[
            { value: "csv", label: "CSV" },
            { value: "canonical", label: "Canonical archive" },
          ]}
        />
        <Text size="sm" c="dimmed">
          {mode === "csv"
            ? "CSV is convenient but lossy. Preview reports every known loss before commit."
            : "Canonical archives preserve Collection IDs, schema, views, values, clears and revisions."}
        </Text>
        <Group>
          <Button variant="default" loading={busy} onClick={exportFile}>
            Export {mode === "csv" ? "CSV" : "archive"}
          </Button>
          <FileInput
            accept={mode === "csv" ? ".csv,text/csv" : ".json,application/json"}
            placeholder={`Choose ${mode === "csv" ? "CSV" : "archive"}`}
            onChange={inspectFile}
            flex={1}
            clearable
          />
        </Group>
        {preview && (
          <>
            <Alert color={preview.valid ? "gray" : "red"}>
              {preview.valid
                ? `${preview.recordCount} records are ready to commit.`
                : "Nothing has been written. Correct the reported errors and preview again."}
            </Alert>
            {preview.issues.length > 0 && (
              <List size="sm">
                {preview.issues.map((issue, index) => (
                  <List.Item key={index}>
                    {issue.row ? `Row ${issue.row}: ` : ""}
                    {issue.column ? `${issue.column}: ` : ""}
                    {issue.message}
                  </List.Item>
                ))}
              </List>
            )}
            {preview.lossReport.length > 0 && (
              <Stack gap={4}>
                <Text size="sm" fw={500}>
                  Loss report
                </Text>
                <List size="sm">
                  {preview.lossReport.map((item) => (
                    <List.Item key={item}>{item}</List.Item>
                  ))}
                </List>
              </Stack>
            )}
            <Group justify="end">
              <Button disabled={!preview.valid} loading={busy} onClick={commit}>
                Commit import
              </Button>
            </Group>
          </>
        )}
      </Stack>
    </Modal>
  );
}
