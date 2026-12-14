// Real React Query cache and space-member modal; synthetic HTTP fixtures only.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createRequire } = require("node:module");
const { pathToFileURL } = require("node:url");
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || "playwright");
const repo = path.resolve(__dirname, "..");
const req = createRequire(path.join(repo, "apps/client/package.json"));
const spaceA = "00000000-0000-4000-8000-000000000001";
const spaceB = "00000000-0000-4000-8000-000000000002";
const userId = "00000000-0000-4000-8000-000000000003";
const groupId = "00000000-0000-4000-8000-000000000004";

async function main() {
  const { createServer } = await import(pathToFileURL(req.resolve("vite")));
  const { default: react } = await import(
    pathToFileURL(req.resolve("@vitejs/plugin-react"))
  );
  const temporary = fs.mkdtempSync(
    path.join(os.tmpdir(), "wrenlore-group-ui-"),
  );
  const server = await createServer({
    configFile: false,
    root: path.join(__dirname, "group-access-ui"),
    cacheDir: temporary,
    plugins: [react()],
    define: { "process.env": {} },
    resolve: {
      alias: [
        {
          find: /^@\/main(?:\.tsx)?$/,
          replacement: path.join(__dirname, "group-access-ui/query.ts"),
        },
        { find: "@", replacement: path.join(repo, "apps/client/src") },
      ],
    },
    server: {
      host: "127.0.0.1",
      port: 0,
      fs: { allow: [repo, fs.realpathSync(path.join(repo, "node_modules"))] },
    },
    logLevel: "error",
  });
  let browser;
  try {
    await server.listen();
    browser = await chromium.launch({ headless: true });
    const page = await browser.newPage();
    const errors = [];
    const requests = [];
    const stale = process.env.GROUP_UI_CASE === "stale";
    let submitted;
    page.on("pageerror", (error) => errors.push(error.message));
    await page.route("**/api/**", async (route) => {
      const request = route.request();
      const body = request.postDataJSON();
      if (request.url().endsWith("/search/suggest")) {
        requests.push(body);
        return route.fulfill({
          json: {
            data: {
              users: body.includeUsers
                ? [
                    {
                      id: userId,
                      name: "Operations",
                      email: "operations@example.invalid",
                    },
                  ]
                : [],
              groups: body.includeGroups
                ? [
                    {
                      id: groupId,
                      name: "Operations",
                      memberCount: stale ? undefined : 4,
                    },
                  ]
                : [],
              pages: body.includePages
                ? [{ id: spaceA, title: `${body.spaceId}:${body.limit}` }]
                : [],
            },
          },
        });
      }
      if (request.url().endsWith("/spaces/members/add")) submitted = body;
      return route.fulfill({
        json: { data: { items: [], meta: { hasNextPage: false } } },
      });
    });
    const query = process.env.GROUP_UI_QUERY || "";
    const probe = process.env.GROUP_UI_PROBE || "mentions";
    await page.goto(
      `http://127.0.0.1:${server.httpServer.address().port}/?query=${encodeURIComponent(query)}&probe=${encodeURIComponent(probe)}`,
    );
    await page
      .getByTestId("suggestion-scope")
      .getByText(`${spaceA}:5`, { exact: true })
      .waitFor();
    const pills = page.getByRole("dialog").locator(".mantine-Pill-root");
    if (stale) {
      await page
        .getByRole("button", { name: "Add space members", exact: true })
        .click();
      await page.getByPlaceholder("Search for users and groups").click();
      await page
        .getByRole("option", { name: /operations@example.invalid/ })
        .click();
      // Older servers omit the count. The group must still be identifiable.
      await page.getByPlaceholder("Search for users and groups").click();
      await page
        .getByRole("option", { name: "Operations", exact: true })
        .click();
      assert.equal(await pills.last().innerText(), "Group · Operations");
      await page.locator(".mantine-Modal-close").click();
      await page.getByRole("dialog").waitFor({ state: "hidden" });
      await page
        .getByRole("button", { name: "Add space members", exact: true })
        .click();
      assert.equal(
        await page
          .getByRole("button", { name: "Add", exact: true })
          .isDisabled(),
        true,
        "Cancel/reopen must not leave a hidden user selection available for submission",
      );
      assert.equal(submitted, undefined);
      assert.deepEqual(errors, []);
      console.log(
        "PASS: cancel/reopen clears selection and prevents hidden user grants",
      );
      return;
    }
    await page
      .getByRole("button", { name: "Add space members", exact: true })
      .click();
    await page.getByPlaceholder("Search for users and groups").click();
    if (query) {
      const requested = page.waitForRequest(
        (request) =>
          request.url().endsWith("/search/suggest") &&
          request.postDataJSON().includeGroups === true &&
          request.postDataJSON().query === query,
        { timeout: 5000 },
      );
      await page.getByPlaceholder("Search for users and groups").fill(query);
      await requested;
    }
    await page
      .getByText("Select a group", { exact: true })
      .waitFor({ timeout: 5000 });
    await page
      .getByRole("option", { name: /operations@example.invalid/ })
      .click();
    assert.equal(
      await pills.first().innerText(),
      "User · Operations · operations@example.invalid",
    );
    await page.getByPlaceholder("Search for users and groups").click();
    await page.getByRole("option", { name: /Operations.*4 members/ }).click();
    await page.getByRole("listbox").waitFor({ state: "hidden" });
    assert.deepEqual(await pills.allInnerTexts(), [
      "User · Operations · operations@example.invalid",
      "Group · Operations · 4 members",
    ]);
    // Undo the user selection while keeping the same-named group.
    await pills.first().locator("button").click();
    assert.deepEqual(await pills.allInnerTexts(), [
      "Group · Operations · 4 members",
    ]);
    await page
      .getByRole("textbox", { name: "Select role", exact: true })
      .click();
    await page.getByRole("option", { name: /Full access/ }).click();
    await page.getByRole("button", { name: "Add", exact: true }).click();
    await page.getByRole("dialog").waitFor({ state: "hidden" });
    assert.deepEqual(submitted, {
      spaceId: spaceA,
      userIds: [],
      groupIds: [groupId],
      role: "admin",
    });
    assert.ok(
      requests.some((r) => r.includeGroups === true),
      "Space picker must request groups despite a fresh mention cache",
    );
    await page
      .getByRole("button", { name: "Add space members", exact: true })
      .click();
    assert.equal(
      await page.getByRole("button", { name: "Add", exact: true }).isDisabled(),
      true,
      "Successful submission must not leave a hidden group selection on reopen",
    );
    await page.locator(".mantine-Modal-close").click();
    await page.getByRole("dialog").waitFor({ state: "hidden" });
    await page
      .getByRole("button", { name: "Change space", exact: true })
      .click();
    await page
      .getByTestId("suggestion-scope")
      .getByText(`${spaceB}:5`, { exact: true })
      .waitFor({ timeout: 5000 });
    await page
      .getByRole("button", { name: "Increase limit", exact: true })
      .click();
    await page
      .getByTestId("suggestion-scope")
      .getByText(`${spaceB}:10`, { exact: true })
      .waitFor({ timeout: 5000 });
    assert.deepEqual(errors, []);
    console.log(
      `PASS: ${probe}/${query || "empty"} cache cannot hide groups; same-name group submits groupIds/admin; space and limit isolate suggestion caches`,
    );
  } finally {
    await browser?.close();
    await server.close();
    fs.rmSync(temporary, { recursive: true, force: true });
  }
}
main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
