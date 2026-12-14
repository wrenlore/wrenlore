/*
 * Release-candidate browser validation for Collections against a real WrenLore
 * server. The target must be an isolated, disposable database.
 */
const assert = require("node:assert/strict");
const path = require("node:path");
const { createRequire } = require("node:module");
const { chromium } = require("playwright");

const repo = path.resolve(__dirname, "..");
const serverRequire = createRequire(
  path.join(repo, "apps/server/package.json"),
);
const postgresModule = serverRequire("postgres");
const postgres = postgresModule.default ?? postgresModule;

const baseUrl = process.env.COLLECTIONS_RC_URL || "http://127.0.0.1:3051";
const databaseUrl = process.env.COLLECTIONS_RC_DATABASE_URL;
const testEmail = process.env.COLLECTIONS_RC_EMAIL;
const testPassword = process.env.COLLECTIONS_RC_PASSWORD;
const outputDir =
  process.env.COLLECTIONS_RC_OUTPUT || "/tmp/wrenlore-collections-rc";

function data(body) {
  return body && typeof body === "object" && "data" in body ? body.data : body;
}

async function responseData(response) {
  const body = await response.json();
  return data(body);
}

async function waitForText(page, text) {
  await page.getByText(text, { exact: false }).first().waitFor();
}

async function main() {
  assert.ok(
    databaseUrl,
    "COLLECTIONS_RC_DATABASE_URL is required and must target disposable data",
  );
  assert.ok(
    testEmail,
    "COLLECTIONS_RC_EMAIL is required for the disposable test account",
  );
  assert.ok(
    testPassword,
    "COLLECTIONS_RC_PASSWORD is required for the disposable test account",
  );

  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({
    viewport: { width: 1440, height: 1000 },
    acceptDownloads: true,
  });
  const page = await context.newPage();
  let touchContext;
  const pageErrors = [];
  const serverErrors = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  page.on("response", (response) => {
    if (response.status() >= 500) {
      serverErrors.push(`${response.status()} ${response.url()}`);
    }
  });

  let sql;
  try {
    await page.goto(`${baseUrl}/setup/register`, {
      waitUntil: "domcontentloaded",
    });
    await page.getByRole("heading", { name: "Create workspace" }).waitFor();
    await page.getByLabel("Workspace Name").fill("Collections RC");
    await page.getByLabel("Your Name").fill("Collections Tester");
    await page.getByLabel("Your Email").fill(testEmail);
    await page.getByLabel("Password").fill(testPassword);
    await page.getByRole("button", { name: "Create workspace" }).click();
    await page.waitForURL(/\/(home|spaces|s\/)/, { timeout: 20_000 });

    await page.goto(`${baseUrl}/settings/workspace`);
    const featureSwitch = page.getByLabel("Enable Collections");
    await featureSwitch.waitFor();
    // Compare the visible tracks. Mantine's checkbox can span the whole row.
    const desktop = page.viewportSize();
    const spaceSwitch = page.getByRole("switch", {
      name: "Allow members to create spaces",
    });
    await spaceSwitch.waitFor();
    for (const viewport of [{ width: 360, height: 800 }, desktop]) {
      await page.setViewportSize(viewport);
      const field = await page.locator("input#name").boundingBox();
      for (const control of [spaceSwitch, featureSwitch]) {
        const track = await control
          .locator("..")
          .locator(".mantine-Switch-track")
          .boundingBox();
        assert.ok(
          Math.abs(track.x + track.width - field.x - field.width) < 2,
          `General settings switches align on the right at ${viewport.width}px`,
        );
      }
    }
    assert.equal(await featureSwitch.isChecked(), false);
    await featureSwitch.evaluate((element) => element.click());
    await page.waitForFunction(
      () =>
        document.querySelector('[aria-label="Enable Collections"]')?.checked,
    );
    await waitForText(page, "Collections enabled");

    const spacesResponse = await context.request.post(`${baseUrl}/api/spaces`, {
      data: { page: 1, limit: 20 },
    });
    assert.equal(spacesResponse.ok(), true);
    const spaces = data(await spacesResponse.json());
    const space = spaces.items[0];
    assert.ok(space?.id && space?.slug, "initial workspace has a usable space");

    await page.goto(`${baseUrl}/s/${space.slug}`);
    const createCollectionButton = page.getByLabel("Create Collection");
    await createCollectionButton.waitFor();
    await createCollectionButton.click();
    const createDialog = page.getByRole("dialog", { name: "New Collection" });
    await createDialog.getByLabel("Name").fill("Delivery register");
    const collectionResponsePromise = page.waitForResponse(
      (response) =>
        response.url().endsWith("/api/collections/create") &&
        response.request().method() === "POST",
    );
    await createDialog
      .getByRole("button", { name: "Create Collection" })
      .click();
    const collection = await responseData(await collectionResponsePromise);
    await page.getByRole("grid").waitFor();
    const collectionUrl = page.url();
    assert.equal(
      await page.getByRole("grid").getAttribute("aria-rowcount"),
      "1",
    );
    await waitForText(page, "0 records");

    await page.getByRole("button", { name: "Property", exact: true }).click();
    await page.getByRole("menuitem", { name: "Add property" }).click();
    const fieldDialog = page.getByRole("dialog", { name: "Add property" });
    await fieldDialog.getByLabel("Name").fill("Estimate");
    await fieldDialog.getByLabel("Type").click();
    await page.getByRole("option", { name: "Number", exact: true }).click();
    const propertyResponsePromise = page.waitForResponse((response) =>
      response.url().endsWith("/api/collections/properties/create"),
    );
    await fieldDialog.getByRole("button", { name: "Save" }).click();
    const estimate = await responseData(await propertyResponsePromise);

    const estimateHeader = page
      .getByRole("columnheader")
      .filter({ hasText: "Estimate" });
    await estimateHeader.waitFor();

    await page.getByRole("button", { name: "View", exact: true }).click();
    const viewDialog = page.getByRole("dialog", { name: "Table view" });
    assert.equal(await viewDialog.getByText("Column widths").count(), 0);
    assert.equal(
      await viewDialog.getByText("Sorts", { exact: true }).count(),
      0,
    );
    await viewDialog.getByRole("button", { name: "Cancel" }).click();
    await viewDialog.waitFor({ state: "hidden" });

    const resizeHandle = page.getByLabel("Resize Estimate column");
    const resizeBox = await resizeHandle.boundingBox();
    assert.ok(resizeBox, "Estimate resize handle has a measurable hit target");
    const resizeResponsePromise = page.waitForResponse((response) =>
      response.url().endsWith("/api/collections/views/update"),
    );
    await page.mouse.move(
      resizeBox.x + resizeBox.width / 2,
      resizeBox.y + resizeBox.height / 2,
    );
    await page.mouse.down();
    await page.mouse.move(
      resizeBox.x + resizeBox.width / 2 + 50,
      resizeBox.y + resizeBox.height / 2,
      { steps: 5 },
    );
    await page.mouse.up();
    assert.equal((await resizeResponsePromise).ok(), true);
    assert.match(
      (await page.getByRole("row").first().getAttribute("style")) || "",
      /240px/,
    );

    const titleHeader = page
      .getByRole("columnheader")
      .filter({ hasText: "Title" });
    let viewUpdate = page.waitForResponse((response) =>
      response.url().endsWith("/api/collections/views/update"),
    );
    await estimateHeader.dragTo(titleHeader);
    assert.equal((await viewUpdate).ok(), true);
    await page.waitForFunction(() =>
      document
        .querySelector('[role="columnheader"]')
        ?.textContent?.includes("Estimate"),
    );
    viewUpdate = page.waitForResponse((response) =>
      response.url().endsWith("/api/collections/views/update"),
    );
    await estimateHeader.dragTo(titleHeader);
    assert.equal((await viewUpdate).ok(), true);
    await page.waitForFunction(() =>
      document
        .querySelector('[role="columnheader"]')
        ?.textContent?.includes("Title"),
    );

    for (const expected of ["ascending", "descending", "none"]) {
      viewUpdate = page.waitForResponse((response) =>
        response.url().endsWith("/api/collections/views/update"),
      );
      await estimateHeader.getByRole("button").first().click();
      assert.equal((await viewUpdate).ok(), true);
      await page.waitForFunction(
        ({ expected }) =>
          [...document.querySelectorAll('[role="columnheader"]')].some(
            (header) =>
              header.textContent?.includes("Estimate") &&
              header.getAttribute("aria-sort") === expected,
          ),
        { expected },
      );
      assert.equal(
        await page.getByText("Summarize", { exact: true }).count(),
        0,
        "ordinary sort clicks never open the summary menu",
      );
    }

    const recordResponsePromise = page.waitForResponse((response) =>
      response.url().endsWith("/api/collections/records/create"),
    );
    await page.getByRole("button", { name: "New record" }).click();
    const record = await responseData(await recordResponsePromise);
    await waitForText(page, "1 record");
    const title = page.getByLabel("Record title").first();
    await title.fill("Discarded title");
    await title.press("Escape");
    assert.equal(await title.inputValue(), "");
    await title.fill("Alpha rollout");
    await title.press("Enter");
    const estimateInput = page.locator('input[aria-label="Estimate"]').first();
    await estimateInput.fill("42.50");
    await estimateInput.press("Enter");
    const clearEstimate = page
      .getByRole("button", { name: "Clear Estimate" })
      .first();
    await clearEstimate.waitFor({ state: "attached" });
    await page.getByRole("button", { name: "New record" }).hover();
    await page.waitForTimeout(150);
    assert.equal(
      await clearEstimate.evaluate(
        (element) => getComputedStyle(element).opacity,
      ),
      "0",
      "clear controls stay hidden outside their cell",
    );
    await estimateInput.focus();
    await page.waitForTimeout(150);
    assert.equal(
      await clearEstimate.evaluate(
        (element) => getComputedStyle(element).opacity,
      ),
      "1",
      "clear control appears while the cell is focused",
    );
    await estimateInput.press("Escape");
    await page.waitForTimeout(150);
    assert.equal(
      await clearEstimate.evaluate(
        (element) => getComputedStyle(element).opacity,
      ),
      "0",
      "Escape leaves the cell and hides its clear control",
    );
    await page.getByLabel("Open Alpha rollout").waitFor();

    await page.getByLabel("Open Alpha rollout").click();
    await page.getByLabel("Collection properties").waitFor();
    assert.equal(
      Number(
        await page
          .getByLabel("Collection properties")
          .getByRole("textbox", { name: "Estimate" })
          .inputValue(),
      ),
      42.5,
    );
    const recordTitle = page.locator('.page-title [contenteditable="true"]');
    await recordTitle.waitFor();
    const pageTitleResponsePromise = page.waitForResponse(
      (response) =>
        response.url().endsWith("/api/pages/update") &&
        response.request().method() === "POST",
    );
    await recordTitle.fill("Alpha rollout revised");
    const pageTitleResponse = await pageTitleResponsePromise;
    assert.equal(pageTitleResponse.ok(), true);
    assert.equal(
      pageTitleResponse.request().postDataJSON().expectedTitleRevision,
      1,
      "record-page title updates carry the Collection title revision",
    );
    assert.equal(
      (await responseData(pageTitleResponse)).titleRevision,
      2,
      "record-page title updates return the committed title revision",
    );
    await page.goBack();
    await page.reload();
    await page.getByRole("grid").waitFor();
    await page.getByLabel("Open Alpha rollout revised").waitFor();

    await page.getByRole("button", { name: "History" }).click();
    const historyDialog = page.getByRole("dialog", {
      name: "Collection history",
    });
    await historyDialog
      .getByText("Title Updated", { exact: true })
      .first()
      .waitFor();
    await historyDialog.getByText("Value Set", { exact: true }).waitFor();
    await historyDialog.locator("button").first().click();

    await page.getByLabel("Collection actions").click();
    await page.getByRole("menuitem", { name: "Import and export" }).click();
    const interchangeDialog = page.getByRole("dialog", {
      name: "Import and export",
    });
    await interchangeDialog
      .getByText("CSV is convenient but lossy", { exact: false })
      .waitFor();
    await interchangeDialog.locator('input[type="file"]').setInputFiles({
      name: "delivery.csv",
      mimeType: "text/csv",
      buffer: Buffer.from("Title,Estimate\nImported row,7.25\n"),
    });
    await interchangeDialog
      .getByText("1 records are ready to commit.", { exact: true })
      .waitFor();
    await interchangeDialog.getByText("Loss report", { exact: true }).waitFor();
    await interchangeDialog
      .getByRole("button", { name: "Commit import" })
      .click();
    await waitForText(page, "1 records imported");
    await waitForText(page, "2 records");

    await estimateHeader.click({ button: "right" });
    const summaryResponsePromise = page.waitForResponse((response) =>
      response.url().endsWith("/api/collections/views/update"),
    );
    await page.getByRole("menuitem", { name: "Sum" }).click();
    assert.equal((await summaryResponsePromise).ok(), true);
    const summaryBar = page.getByLabel("Column summaries");
    await summaryBar.getByRole("button", { name: /Sum.*49[.,]75/ }).waitFor();

    // Acceptance: a hidden property used only as a new-record default can be
    // archived entirely through the UI. The toolbar Property menu must reach
    // the edit dialog for hidden properties, the archive dialog must explain
    // the block, and view settings must clear the default (showing the
    // option name, not its UUID) without unhiding the property.
    await page.getByRole("button", { name: "Property", exact: true }).click();
    await page.getByRole("menuitem", { name: "Add property" }).click();
    const priorityDialog = page.getByRole("dialog", { name: "Add property" });
    await priorityDialog.getByLabel("Name").fill("Priority");
    await priorityDialog.getByLabel("Type").click();
    await page.getByRole("option", { name: "Select", exact: true }).click();
    const priorityResponsePromise = page.waitForResponse((response) =>
      response.url().endsWith("/api/collections/properties/create"),
    );
    await priorityDialog.getByRole("button", { name: "Save" }).click();
    const priority = await responseData(await priorityResponsePromise);

    await page.getByRole("button", { name: "Property", exact: true }).click();
    await page.getByRole("menuitem", { name: "Edit Priority" }).click();
    const optionDialog = page.getByRole("dialog", { name: "Edit Priority" });
    await optionDialog.getByLabel("New option").fill("High");
    const optionResponsePromise = page.waitForResponse((response) =>
      response.url().endsWith("/api/collections/options/create"),
    );
    await optionDialog.getByRole("button", { name: "Add" }).click();
    const optionResponse = await optionResponsePromise;
    assert.ok(optionResponse.ok());
    const highOption = await responseData(optionResponse);
    assert.ok(highOption.id, "creating High returned an option ID");
    await optionDialog.getByRole("button", { name: "Cancel" }).click();
    await optionDialog.waitFor({ state: "hidden" });

    let freshCollection = await responseData(
      await context.request.post(`${baseUrl}/api/collections/info-by-page`, {
        data: { pageId: collection.page.id },
      }),
    );
    const defaultView = freshCollection.views[0];
    assert.equal(
      (
        await context.request.post(`${baseUrl}/api/collections/views/update`, {
          data: {
            viewId: defaultView.id,
            expectedRevision: defaultView.revision,
            name: defaultView.name,
            definition: {
              ...defaultView.definition,
              creationDefaults: {
                [priority.id]: highOption.id,
                [estimate.id]: 1,
              },
            },
          },
        })
      ).ok(),
      true,
    );
    await page.reload();
    await page.getByRole("grid").waitFor();

    await page.getByRole("button", { name: "View", exact: true }).click();
    const hideDialog = page.getByRole("dialog", { name: "Table view" });
    await hideDialog.getByLabel("Columns").click();
    await page.getByRole("option", { name: "Priority", exact: true }).click();
    const hideResponsePromise = page.waitForResponse((response) =>
      response.url().endsWith("/api/collections/views/update"),
    );
    await hideDialog.getByRole("button", { name: "Save view" }).click();
    assert.equal((await hideResponsePromise).ok(), true);
    await page.waitForFunction(() =>
      ![...document.querySelectorAll('[role="columnheader"]')].some(
        (header) => header.textContent?.includes("Priority"),
      ),
    );

    await page.getByRole("button", { name: "Property", exact: true }).click();
    await page.getByRole("menuitem", { name: "Edit Priority" }).click();
    const blockedDialog = page.getByRole("dialog", { name: "Edit Priority" });
    const blockedResponsePromise = page.waitForResponse((response) =>
      response.url().endsWith("/api/collections/properties/archive"),
    );
    await blockedDialog
      .getByRole("button", { name: "Archive property" })
      .click();
    const blockedResponse = await blockedResponsePromise;
    assert.equal(blockedResponse.status(), 400);
    assert.equal(
      (await blockedResponse.json()).code,
      "COLLECTION_PROPERTY_IN_USE",
    );
    await blockedDialog
      .getByText(
        `Priority is used as a new-record default in ${defaultView.name}.`,
        { exact: true },
      )
      .waitFor();
    assert.equal(await blockedDialog.isVisible(), true);

    await blockedDialog.getByRole("button", { name: "Cancel" }).click();
    await blockedDialog.waitFor({ state: "hidden" });
    await page.getByRole("button", { name: "View", exact: true }).click();
    const clearDialog = page.getByRole("dialog", { name: "Table view" });
    await clearDialog
      .getByText("New-record defaults", { exact: true })
      .waitFor();
    await clearDialog
      .getByText("Priority (hidden)", { exact: true })
      .waitFor();
    await clearDialog.getByText("High", { exact: true }).waitFor();
    const clearResponsePromise = page.waitForResponse((response) =>
      response.url().endsWith("/api/collections/views/update"),
    );
    await clearDialog.getByLabel("Clear default for Priority").click();
    await clearDialog.getByRole("button", { name: "Save view" }).click();
    assert.equal((await clearResponsePromise).ok(), true);

    await page.getByRole("button", { name: "Property", exact: true }).click();
    await page.getByRole("menuitem", { name: "Edit Priority" }).click();
    const archiveDialog = page.getByRole("dialog", { name: "Edit Priority" });
    const archiveResponsePromise = page.waitForResponse((response) =>
      response.url().endsWith("/api/collections/properties/archive"),
    );
    await archiveDialog
      .getByRole("button", { name: "Archive property" })
      .click();
    assert.equal((await archiveResponsePromise).ok(), true);
    await archiveDialog.waitFor({ state: "hidden" });
    await page.getByRole("grid").waitFor();
    assert.equal(
      await page
        .getByRole("columnheader")
        .filter({ hasText: "Priority" })
        .count(),
      0,
    );

    freshCollection = await responseData(
      await context.request.post(`${baseUrl}/api/collections/info-by-page`, {
        data: { pageId: collection.page.id },
      }),
    );
    assert.deepEqual(
      freshCollection.views[0].definition.creationDefaults,
      { [estimate.id]: 1 },
    );
    assert.ok(
      !freshCollection.properties.some(
        (item) => item.id === priority.id,
      ),
      "archived hidden property leaves the active property list",
    );

    sql = postgres(databaseUrl, { max: 1 });
    await sql`
      with inserted as (
        insert into pages (
          slug_id, title, position, parent_page_id, space_id, workspace_id,
          creator_id, last_updated_by_id, kind
        )
        select
          'browser-scale-' || lpad(series::text, 5, '0'),
          'Browser scale ' || lpad(series::text, 5, '0'),
          'browser-scale-' || lpad(series::text, 5, '0'),
          ${collection.page.id}, ${space.id}, ${collection.workspaceId},
          ${record.page.creatorId}, ${record.page.creatorId}, 'collection_record'
        from generate_series(1, 10000) as series
        returning id, slug_id
      )
      insert into collection_records (collection_id, page_id, position, created_by_id)
      select ${collection.id}, id, slug_id, ${record.page.creatorId} from inserted
    `;
    await sql`
      insert into collection_values (
        collection_id, record_page_id, property_id, value_type, is_set,
        number_value, revision, updated_by_id
      )
      select
        ${collection.id}, record.page_id, ${estimate.id}, 'number', true,
        substring(page.slug_id from 15)::numeric, 1, ${record.page.creatorId}
      from collection_records record
      join pages page on page.id = record.page_id
      where record.collection_id = ${collection.id}
        and page.slug_id like 'browser-scale-%'
    `;
    await page.reload();
    await waitForText(page, "10,002 records");
    const grid = page.getByRole("grid");
    assert.equal(await grid.getAttribute("aria-rowcount"), "10004");
    assert.ok(
      (await grid.getByRole("row").count()) < 60,
      "10,002 records keep a bounded DOM window",
    );
    const viewport = grid.locator("[class*='viewport']");
    for (let index = 0; index < 3; index += 1) {
      await viewport.evaluate((element) => {
        element.scrollTop = element.scrollHeight;
        element.dispatchEvent(new Event("scroll", { bubbles: true }));
      });
      await page.waitForTimeout(500);
      assert.ok(
        (await grid.getByRole("row").count()) < 60,
        "scrolling retains a bounded rendered row window",
      );
    }

    await page.screenshot({
      path: `${outputDir}/collections-desktop.png`,
      fullPage: true,
    });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.reload();
    await page.getByRole("grid").waitFor();
    await waitForText(page, "10,002 records");
    assert.equal(await page.getByRole("grid").isVisible(), true);
    assert.ok((await page.getByRole("grid").getByRole("row").count()) > 1);
    assert.ok(
      await page
        .getByRole("grid")
        .locator("[class*='viewport']")
        .evaluate((element) => element.scrollWidth > element.clientWidth),
      "narrow view keeps wide data inside the Table scroller",
    );
    await page.screenshot({
      path: `${outputDir}/collections-narrow.png`,
      fullPage: true,
    });

    touchContext = await browser.newContext({
      viewport: { width: 390, height: 844 },
      isMobile: true,
      hasTouch: true,
    });
    const touchErrors = [];
    const touchPage = await touchContext.newPage();
    touchPage.on("pageerror", (error) => touchErrors.push(error.message));
    const touchLogin = await touchContext.request.post(
      `${baseUrl}/api/auth/login`,
      {
        data: {
          email: testEmail,
          password: testPassword,
        },
      },
    );
    assert.equal(touchLogin.ok(), true);
    await touchPage.goto(collectionUrl);
    await waitForText(touchPage, "10,002 records");
    const touchGrid = touchPage.getByRole("grid");
    assert.equal(await touchGrid.getAttribute("aria-rowcount"), "10004");
    await touchPage.getByRole("button", { name: "New record" }).tap();
    await waitForText(touchPage, "10,003 records");

    const touchViewport = touchGrid.locator("[class*='viewport']");
    const box = await touchViewport.boundingBox();
    assert.ok(box, "touch Table viewport has a measurable hit target");
    const beforeTouchScroll = await touchViewport.evaluate(
      (element) => element.scrollTop,
    );
    const cdp = await touchContext.newCDPSession(touchPage);
    const x = box.x + Math.min(box.width / 2, 180);
    const startY = box.y + Math.min(box.height - 30, 300);
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchStart",
      touchPoints: [{ x, y: startY }],
    });
    for (const delta of [50, 100, 150, 200]) {
      await cdp.send("Input.dispatchTouchEvent", {
        type: "touchMove",
        touchPoints: [{ x, y: startY - delta }],
      });
    }
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchEnd",
      touchPoints: [],
    });
    await touchPage.waitForTimeout(500);
    assert.ok(
      (await touchViewport.evaluate((element) => element.scrollTop)) >
        beforeTouchScroll,
      "a touch drag scrolls the Table instead of entering a cell editor",
    );
    assert.deepEqual(touchErrors, []);
    await touchContext.close();
    touchContext = undefined;

    assert.deepEqual(pageErrors, []);
    assert.deepEqual(serverErrors, []);
    console.log(
      "PASS: setup, feature gate, auto-visible property, drag resize/reorder, isolated header sort/context menu, focus-only clear controls, full-result summary, typed edit, keyboard cancel/commit, revision-safe record page, history, CSV preview/commit, hidden property archive and default preservation, 10k bounded scroll, narrow viewport, touch tap/scroll",
    );
  } finally {
    await sql?.end({ timeout: 5 });
    await touchContext?.close();
    await browser.close();
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
