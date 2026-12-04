import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import { Button, MantineProvider } from "@mantine/core";
import { Notifications } from "@mantine/notifications";
import { QueryClientProvider } from "@tanstack/react-query";
import { queryClient } from "./query";
import i18n from "i18next";
import { initReactI18next } from "react-i18next";
import { useSearchSuggestionsQuery } from "../../apps/client/src/features/search/queries/search-query";
import AddSpaceMembersModal from "../../apps/client/src/features/space/components/add-space-members-modal";
import "@mantine/core/styles.css";
import "@mantine/notifications/styles.css";

i18n.use(initReactI18next).init({
  lng: "en",
  fallbackLng: "en",
  resources: { en: { translation: {} } },
  interpolation: { escapeValue: false },
});

function Fixture() {
  const initial = new URLSearchParams(location.search);
  const [spaceId, setSpaceId] = useState(
    "00000000-0000-4000-8000-000000000001",
  );
  const [limit, setLimit] = useState(5);
  // Match the empty-query preload used when opening the real mention picker.
  const { data } = useSearchSuggestionsQuery({
    query: initial.get("query") ?? "",
    includeUsers: initial.get("probe") !== "links",
    includePages: true,
    spaceId,
    limit,
    preload: true,
  });
  return (
    <>
      <output data-testid="suggestion-scope">{data?.pages?.[0]?.title}</output>
      <Button
        onClick={() => setSpaceId("00000000-0000-4000-8000-000000000002")}
      >
        Change space
      </Button>
      <Button onClick={() => setLimit(10)}>Increase limit</Button>
      <AddSpaceMembersModal spaceId="00000000-0000-4000-8000-000000000001" />
    </>
  );
}

createRoot(document.getElementById("root")!).render(
  <MantineProvider>
    <Notifications />
    <QueryClientProvider client={queryClient}>
      <Fixture />
    </QueryClientProvider>
  </MantineProvider>,
);
