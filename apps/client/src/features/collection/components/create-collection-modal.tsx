import { Button, Group, Modal, Stack, TextInput } from "@mantine/core";
import { useAtom } from "jotai";
import { useQueryEmit } from "@/features/websocket/use-query-emit";
import { useState } from "react";
import { useNavigate } from "react-router";
import { treeDataAtom } from "@/features/page/tree/atoms/tree-data-atom";
import { sortPositionKeys } from "@/features/page/tree/utils/utils";
import { buildPageUrl } from "@/features/page/page.utils";
import { queryClient } from "@/main";
import { useCreateCollection } from "../queries/collection-query";

interface CreateCollectionModalProps {
  opened: boolean;
  onClose: () => void;
  spaceId: string;
  spaceSlug: string;
}

export function CreateCollectionModal({
  opened,
  onClose,
  spaceId,
  spaceSlug,
}: CreateCollectionModalProps) {
  const [title, setTitle] = useState("");
  const [treeData, setTreeData] = useAtom(treeDataAtom);
  const create = useCreateCollection();
  const navigate = useNavigate();
  const emit = useQueryEmit();

  const submit = async () => {
    const collection = await create.mutateAsync({
      title: title.trim() || "Untitled Collection",
      spaceId,
    });
    const page = collection.page;
    const node = {
      id: page.id,
      slugId: page.slugId,
      name: page.title,
      icon: page.icon,
      kind: "collection" as const,
      position: page.position,
      spaceId: page.spaceId,
      parentPageId: page.parentPageId,
      hasChildren: false,
      canEdit: true,
      children: [],
    };
    const nextTree = sortPositionKeys([
      ...treeData.filter((candidate) => candidate.id !== page.id),
      node,
    ]);
    const index = nextTree.findIndex((candidate) => candidate.id === page.id);
    setTreeData(nextTree);
    setTimeout(() => {
      emit({
        operation: "addTreeNode",
        spaceId,
        payload: { parentId: null, index, data: node },
      });
    }, 50);
    await queryClient.invalidateQueries({
      queryKey: ["root-sidebar-pages", spaceId],
    });
    setTitle("");
    onClose();
    navigate(buildPageUrl(spaceSlug, page.slugId, page.title));
  };

  return (
    <Modal opened={opened} onClose={onClose} title="New Collection" centered>
      <Stack>
        <TextInput
          label="Name"
          placeholder="Projects"
          value={title}
          maxLength={255}
          autoFocus
          onChange={(event) => setTitle(event.currentTarget.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") submit();
          }}
        />
        <Group justify="end">
          <Button variant="default" onClick={onClose}>
            Cancel
          </Button>
          <Button loading={create.isPending} onClick={submit}>
            Create Collection
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}
