import { Loader } from "@mantine/core";
import { useTranslation } from "react-i18next";
import { SettingsSwitch } from "@/components/settings/settings-switch";
import {
  useCollectionFeatureStatus,
  useUpdateCollectionFeatureStatus,
} from "../queries/collection-query";

export function CollectionSetting() {
  const { t } = useTranslation();
  const status = useCollectionFeatureStatus();
  const update = useUpdateCollectionFeatureStatus();

  if (status.isLoading) return <Loader mt="xl" size="xs" />;
  if (!status.data) return null;

  return (
    <SettingsSwitch
      label={t("Collections")}
      aria-label={t("Enable Collections")}
      description={t("Add structured Table views to pages in this workspace.")}
      checked={status.data.enabled}
      disabled={update.isPending}
      onChange={(event) => update.mutate(event.currentTarget.checked)}
    />
  );
}
