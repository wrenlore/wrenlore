// DATABASE_URL must point to a disposable local *_group_test database.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { createRequire } from "node:module";
import { Kysely, CamelCasePlugin } from "kysely";
import { PostgresJSDialect } from "kysely-postgres-js";
import { EventEmitter2 } from "@nestjs/event-emitter";
import { SpaceMemberRepo } from "../apps/server/src/database/repos/space/space-member.repo";
import { SpaceRepo } from "../apps/server/src/database/repos/space/space.repo";
import { GroupRepo } from "../apps/server/src/database/repos/group/group.repo";
import SpaceAbilityFactory from "../apps/server/src/core/casl/abilities/space-ability.factory";
import { findHighestUserSpaceRole } from "../apps/server/src/database/repos/space/utils";
import {
  SpaceCaslAction,
  SpaceCaslSubject,
} from "../apps/server/src/core/casl/interfaces/space-ability.type";
import type { KyselyDB } from "../apps/server/src/database/types/kysely.types";
import type { User } from "../apps/server/src/database/types/entity.types";
import { PaginationOptions } from "../apps/server/src/database/pagination/pagination-options";

const requireServer = createRequire(
  new URL("../apps/server/package.json", import.meta.url),
);
const postgres = requireServer("postgres");

test("typed group grants provide space visibility and admin access without direct grants", async () => {
  const url = new URL(process.env.DATABASE_URL || "");
  assert.ok(["127.0.0.1", "localhost"].includes(url.hostname));
  assert.match(url.pathname, /_group_test$/);
  const schema = `group_access_${randomUUID().replaceAll("-", "")}`;
  const admin = postgres(url.toString(), { max: 1, onnotice: () => {} });
  await admin.unsafe(`CREATE SCHEMA ${schema}`);
  const pg = postgres(url.toString(), {
    max: 1,
    connection: { search_path: schema },
  });
  const db = new Kysely<any>({
    dialect: new PostgresJSDialect({ postgres: pg }),
    plugins: [new CamelCasePlugin()],
  });
  try {
    await pg.unsafe(`
      CREATE TABLE users (id uuid PRIMARY KEY, workspace_id uuid, name text, email text, avatar_url text);
      CREATE TABLE groups (id uuid PRIMARY KEY, workspace_id uuid, name text, is_default boolean DEFAULT false);
      CREATE TABLE group_users (id uuid DEFAULT gen_random_uuid(), user_id uuid REFERENCES users(id), group_id uuid REFERENCES groups(id));
      CREATE TABLE spaces (id uuid PRIMARY KEY, workspace_id uuid, name text, slug text);
      CREATE TABLE space_members (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid REFERENCES users(id), group_id uuid REFERENCES groups(id), space_id uuid REFERENCES spaces(id), role text NOT NULL, created_at timestamptz DEFAULT now(), UNIQUE(space_id,user_id), UNIQUE(space_id,group_id), CHECK ((user_id IS NULL) <> (group_id IS NULL)));
    `);
    const workspaceId = randomUUID(),
      spaceId = randomUUID(),
      groupId = randomUUID();
    const sameNameUserId = randomUUID();
    const members = Array.from({ length: 4 }, (_, i) => ({
      id: randomUUID(),
      workspaceId,
      name: `Member ${i}`,
      email: `member${i}@example.invalid`,
    }));
    await db
      .insertInto("users")
      .values([
        ...members,
        {
          id: sameNameUserId,
          workspaceId,
          name: "Operations",
          email: "operations@example.invalid",
        },
      ])
      .execute();
    await db
      .insertInto("groups")
      .values({ id: groupId, workspaceId, name: "Operations" })
      .execute();
    await db
      .insertInto("groupUsers")
      .values(members.map((member) => ({ userId: member.id, groupId })))
      .execute();
    await db
      .insertInto("spaces")
      .values({
        id: spaceId,
        workspaceId,
        name: "Test space",
        slug: "test-space",
      })
      .execute();
    const typedDb = db as KyselyDB;
    const spaceRepo = new SpaceRepo(typedDb, new EventEmitter2());
    const repo = new SpaceMemberRepo(
      typedDb,
      new GroupRepo(typedDb),
      spaceRepo,
    );
    const abilityFactory = new SpaceAbilityFactory(repo);

    // Same-name user access must never accidentally confer access on the group.
    await repo.insertSpaceMember({
      userId: sameNameUserId,
      spaceId,
      role: "admin",
    });
    for (const member of members) {
      assert.equal(await repo.getUserSpaceRoles(member.id, spaceId), undefined);
      assert.deepEqual(await repo.getUserSpaceIds(member.id), []);
    }
    await repo.insertSpaceMember({ groupId, spaceId, role: "admin" });
    for (const member of members) {
      assert.equal(
        findHighestUserSpaceRole(
          await repo.getUserSpaceRoles(member.id, spaceId),
        ),
        "admin",
      );
      assert.deepEqual(await repo.getUserSpaceIds(member.id), [spaceId]);
      const spaces = await repo.getUserSpaces(
        member.id,
        new PaginationOptions(),
      );
      assert.equal(spaces.items[0].id, spaceId);
      const ability = await abilityFactory.createForUser(
        member as User,
        spaceId,
      );
      assert.equal(
        ability.can(SpaceCaslAction.Manage, SpaceCaslSubject.Settings),
        true,
      );
    }
    const listed = await repo.getSpaceMembersPaginated(
      spaceId,
      new PaginationOptions(),
    );
    assert.ok(
      listed.items.some(
        (m: any) =>
          m.type === "group" &&
          m.id === groupId &&
          m.role === "admin" &&
          Number(m.memberCount) === 4,
      ),
    );
    assert.ok(
      listed.items.some(
        (m: any) => m.type === "user" && m.id === sameNameUserId,
      ),
    );
    await repo.insertSpaceMember({
      userId: members[0].id,
      spaceId,
      role: "reader",
    });
    assert.equal(
      findHighestUserSpaceRole(
        await repo.getUserSpaceRoles(members[0].id, spaceId),
      ),
      "admin",
    );
    await db
      .deleteFrom("spaceMembers")
      .where("userId", "=", members[0].id)
      .execute();
    assert.equal(
      findHighestUserSpaceRole(
        await repo.getUserSpaceRoles(members[0].id, spaceId),
      ),
      "admin",
    );
    await db
      .deleteFrom("groupUsers")
      .where("userId", "=", members[0].id)
      .execute();
    assert.deepEqual(await repo.getUserSpaceIds(members[0].id), []);
    await db
      .deleteFrom("spaceMembers")
      .where("groupId", "=", groupId)
      .execute();
    assert.equal(
      await repo.getUserSpaceRoles(members[1].id, spaceId),
      undefined,
    );
    const outsider = { id: randomUUID(), workspaceId: randomUUID() } as User;
    await assert.rejects(
      abilityFactory.createForUser(outsider, spaceId),
      /Space permissions not found/,
    );
  } finally {
    await db.destroy();
    await admin.unsafe(`DROP SCHEMA ${schema} CASCADE`);
    await admin.end();
  }
});
