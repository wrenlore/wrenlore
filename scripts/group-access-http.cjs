// Boots a real compiled app against disposable local Postgres/Redis only.
const assert = require("node:assert/strict");
const { randomBytes } = require("node:crypto");
const { spawn } = require("node:child_process");
const { once } = require("node:events");
const { createRequire } = require("node:module");
const net = require("node:net");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const repo = path.resolve(__dirname, "..");
const req = createRequire(path.join(repo, "apps/server/package.json"));
const postgres = req("postgres");
const bcrypt = req("bcrypt");

async function main() {
  assert.equal(process.env.WRENLORE_GROUP_TEST, "disposable");
  const database = new URL(process.env.DATABASE_URL);
  assert.ok(["localhost", "127.0.0.1"].includes(database.hostname));
  assert.match(database.pathname, /_group_test$/);
  const redis = new URL(process.env.REDIS_URL);
  assert.ok(["localhost", "127.0.0.1"].includes(redis.hostname));
  const appRoot = path.resolve(process.env.WRENLORE_GROUP_APP_ROOT || repo);
  const temporary = fs.mkdtempSync(
    path.join(os.tmpdir(), "wrenlore-group-http-"),
  );
  const logPath = path.join(temporary, "server.log");
  const log = fs.openSync(logPath, "w", 0o600);
  const workingDirectory = path.join(temporary, "apps/server");
  fs.mkdirSync(workingDirectory, { recursive: true });
  const sql = postgres(database.toString(), { max: 2, onnotice: () => {} });
  const socket = net.createServer();
  socket.listen(0, "127.0.0.1");
  await once(socket, "listening");
  const port = socket.address().port;
  await new Promise((resolve) => socket.close(resolve));
  const base = `http://127.0.0.1:${port}`;
  let child;
  let checked = 0;
  async function http(route, body, cookie, expectedStatus) {
    const response = await fetch(`${base}/api${route}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(cookie ? { Cookie: cookie } : {}),
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(15000),
    });
    if (expectedStatus) assert.equal(response.status, expectedStatus, route);
    else assert.ok(response.ok, `${route}: HTTP ${response.status}`);
    const value = await response.json();
    return {
      data: value.data ?? value,
      cookie: response.headers.get("set-cookie")?.split(";", 1)[0],
    };
  }
  try {
    child = spawn(
      process.execPath,
      [path.join(appRoot, "apps/server/dist/main.js")],
      {
        cwd: workingDirectory,
        env: {
          ...process.env,
          APP_SECRET: randomBytes(32).toString("hex"),
          APP_URL: base,
          PORT: String(port),
          HOST: "127.0.0.1",
          NODE_ENV: "production",
          MAIL_DRIVER: "log",
          DISABLE_TELEMETRY: "true",
          STORAGE_DRIVER: "local",
          DATABASE_MAX_POOL: "4",
        },
        stdio: ["ignore", log, log],
      },
    );
    let healthy = false;
    for (let attempt = 0; attempt < 150; attempt++) {
      if (child.exitCode !== null)
        throw new Error("Disposable app exited during startup");
      try {
        if (
          (
            await fetch(`${base}/api/health`, {
              signal: AbortSignal.timeout(500),
            })
          ).ok
        ) {
          healthy = true;
          break;
        }
      } catch {}
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
    assert.ok(healthy, "Disposable app did not become healthy");
    const password = randomBytes(24).toString("hex");
    const setup = await http("/auth/setup", {
      name: "Test Administrator",
      email: "admin@example.invalid",
      password,
      workspaceName: "Group access sandbox",
    });
    const owner = setup.cookie;
    assert.ok(owner, "Setup must issue a real auth cookie");
    const [workspace] = await sql`SELECT id FROM workspaces`;
    assert.ok(workspace);
    const hash = await bcrypt.hash(password, 10);
    const members = [];
    for (let index = 0; index < 5; index++) {
      const email = `member${index}@example.invalid`;
      const [member] = await sql`
        INSERT INTO users (name, email, password, role, workspace_id, email_verified_at)
        VALUES (${`Test Member ${index}`}, ${email}, ${hash}, 'member', ${workspace.id}, now())
        RETURNING id
      `;
      const login = await http("/auth/login", { email, password });
      assert.ok(login.cookie);
      const me = await http("/users/me", {}, login.cookie);
      assert.equal(
        me.data.user.id,
        member.id,
        "Signed-in UUID must match the group fixture account",
      );
      members.push({ id: member.id, cookie: login.cookie });
    }
    const [sameNameUser] = await sql`
      INSERT INTO users (name, email, role, workspace_id)
      VALUES ('Operations', 'operations@example.invalid', 'member', ${workspace.id}) RETURNING id
    `;
    const group = (
      await http(
        "/groups/create",
        { name: "Operations", userIds: members.slice(0, 4).map((m) => m.id) },
        owner,
      )
    ).data;
    const suggestions = (
      await http(
        "/search/suggest",
        { query: "Operations", includeUsers: true, includeGroups: true },
        owner,
      )
    ).data;
    assert.equal(suggestions.users[0].id, sameNameUser.id);
    assert.equal(suggestions.groups[0].id, group.id);
    assert.equal(Number(suggestions.groups[0].memberCount), 4);
    const space = (
      await http(
        "/spaces/create",
        { name: "Private test space", slug: "groupcheck" },
        owner,
      )
    ).data;
    async function checkAccess(member, allowed) {
      const spaces = (await http("/spaces", {}, member.cookie)).data;
      assert.equal(
        spaces.items.some((s) => s.id === space.id),
        allowed,
        "Space list visibility",
      );
      for (const reference of [space.id, space.slug]) {
        const info = await http(
          "/spaces/info",
          { spaceId: reference },
          member.cookie,
          allowed ? 200 : 404,
        );
        if (allowed)
          assert.equal(
            info.data.membership.role,
            "admin",
            "Full access inherited through group",
          );
        else assert.equal(info.data.message, "Space permissions not found");
      }
      checked++;
    }
    await http(
      "/spaces/members/add",
      {
        spaceId: space.id,
        userIds: [sameNameUser.id],
        groupIds: [],
        role: "admin",
      },
      owner,
    );
    for (const member of members.slice(0, 4)) await checkAccess(member, false);
    await http(
      "/spaces/members/add",
      { spaceId: space.id, userIds: [], groupIds: [group.id], role: "admin" },
      owner,
    );
    const [stored] =
      await sql`SELECT role FROM space_members WHERE space_id=${space.id} AND group_id=${group.id}`;
    assert.equal(
      stored.role,
      "admin",
      "Actual API must persist the group grant",
    );
    const [direct] =
      await sql`SELECT count(*)::int AS count FROM space_members WHERE space_id=${space.id} AND user_id IN ${sql(members.map((m) => m.id))}`;
    assert.equal(
      direct.count,
      0,
      "Group-only test must have no direct user grants",
    );
    for (const member of members.slice(0, 4)) await checkAccess(member, true);
    await http(
      "/spaces/members/add",
      {
        spaceId: space.id,
        userIds: [members[0].id],
        groupIds: [],
        role: "admin",
      },
      owner,
    );
    await http(
      "/spaces/members/remove",
      { spaceId: space.id, userId: members[0].id },
      owner,
    );
    await checkAccess(members[0], true);
    await checkAccess(members[4], false);
    await http(
      "/groups/members/add",
      { groupId: group.id, userIds: [members[4].id] },
      owner,
    );
    await checkAccess(members[4], true);
    await http(
      "/groups/members/remove",
      { groupId: group.id, userId: members[3].id },
      owner,
    );
    await checkAccess(members[3], false);
    await http(
      "/spaces/members/remove",
      { spaceId: space.id, groupId: group.id },
      owner,
    );
    for (const member of [members[0], members[1], members[2], members[4]])
      await checkAccess(member, false);
    console.log(
      `PASS: ${checked} authenticated access checks cover space visibility, UUID/slug opening, four group-only members, adding a new group member, direct-grant removal, and revocation`,
    );
  } catch (error) {
    console.error(`Disposable server log: ${logPath}`);
    throw error;
  } finally {
    if (child) {
      child.kill("SIGTERM");
      if (child.exitCode === null)
        await Promise.race([
          once(child, "exit"),
          new Promise((resolve) => setTimeout(resolve, 5000)),
        ]);
      if (child.exitCode === null) child.kill("SIGKILL");
    }
    await sql.end();
    fs.closeSync(log);
  }
}
main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
