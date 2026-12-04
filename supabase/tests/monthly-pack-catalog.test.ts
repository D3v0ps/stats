// Migration 0013 adds the monthly pack's catalog entries (seed.test.ts checks they mirror
// catalog.ts). It must also be safe on the hosted project, where it may run once more by
// hand from the SQL editor and where an admin may already have added or edited entries:
// insert-only, idempotent, and never overwriting what is there.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, MIGRATIONS_DIR, migrationFiles, type Db } from "./harness";

const FILE = "0013_monthly_pack_catalog.sql";
const SQL = readFileSync(join(MIGRATIONS_DIR, FILE), "utf8");
const STUBS = readFileSync(fileURLToPath(new URL("./stubs.sql", import.meta.url)), "utf8");

/** Every catalog row the migration can touch, as comparable JSON. */
async function catalogSnapshot(db: Db): Promise<unknown> {
  const q = async (sql: string) => (await db.query(sql)).rows;
  return {
    groups: await q("select key, name, sign, sort from public.account_groups order by key"),
    ranges: await q(
      "select group_key, from_account, to_account from public.account_group_ranges order by id",
    ),
    dimensions: await q(
      "select id, key, label, is_personal, unknown_policy from public.dimensions order by id",
    ),
    links: await q("select dataset_id, dimension_id from public.dataset_dimensions order by 1, 2"),
    values: await q(
      "select dimension_id, code, label, sort from public.dimension_values order by id",
    ),
    metrics: await q("select * from public.metrics order by id"),
  };
}

describe("migration 0013 (monthly pack catalog)", () => {
  let db: Db;
  beforeAll(async () => {
    db = await createTestDb();
  });
  afterAll(async () => {
    await db.close();
  });

  it("only inserts: no update, delete or truncate", () => {
    const statements = SQL.replace(/--.*$/gm, "");
    expect(statements).not.toMatch(/\b(update|delete|truncate|drop|alter)\b/i);
  });

  it("changes nothing when it runs a second time", async () => {
    const before = await catalogSnapshot(db);
    await db.exec(SQL);
    expect(await catalogSnapshot(db)).toEqual(before);
  });

  it("keeps entries an admin has edited", async () => {
    await db.exec(`
      update public.metrics set description = 'Egen text', formula = 'fakturerat_ip - lonekostnad'
        where key = 'tb1';
      update public.dimensions set label = 'Nivå (AF)' where key = 'niva';
      update public.account_group_ranges set to_account = 7899 where group_key = 'rorelseresultat';
      update public.dimension_values set label = 'Rörelseresultat (EBIT)'
        where code = 'rorelseresultat';
    `);
    const before = await catalogSnapshot(db);
    await db.exec(SQL);
    expect(await catalogSnapshot(db)).toEqual(before);
  });
});

describe("migration 0013 on a project that already has some of its keys", () => {
  let db: PGlite;
  beforeAll(async () => {
    db = new PGlite();
    await db.exec(STUBS);
    for (const file of migrationFiles().filter((f) => f < FILE)) {
      await db.exec(readFileSync(join(MIGRATIONS_DIR, file), "utf8"));
    }
    // An admin created "tb1" and "niva" by hand before the seed had them.
    await db.exec(`
      insert into public.metrics (key, name, unit, kind, higher_is_better, decimals, formula)
        values ('tb1', 'Eget TB', 'kr', 'formula', true, 0, 'fakturerat_ip - lonekostnad');
      insert into public.dimensions (key, label, is_personal, unknown_policy)
        values ('niva', 'Egen nivå', false, 'ask');
    `);
    await db.exec(SQL);
  });
  afterAll(async () => {
    await db.close();
  });

  it("leaves the hand-made entries alone and adds the rest", async () => {
    const tb1 = await db.query<{ name: string; is_system: boolean; formula: string }>(
      "select name, is_system, formula from public.metrics where key = 'tb1'",
    );
    expect(tb1.rows).toEqual([
      { name: "Eget TB", is_system: false, formula: "fakturerat_ip - lonekostnad" },
    ]);
    const niva = await db.query<{ label: string; unknown_policy: string }>(
      "select label, unknown_policy from public.dimensions where key = 'niva'",
    );
    expect(niva.rows).toEqual([{ label: "Egen nivå", unknown_policy: "ask" }]);
    const added = await db.query<{ key: string }>(
      `select key from public.metrics
       where key in ('konsultkostnad', 'fakturerade_kunder', 'sjuka_konsulter',
         'fakturerade_deltagare', 'rorelseresultat', 'tb_marginal', 'timpris')
       order by id`,
    );
    expect(added.rows.map((r) => r.key)).toEqual([
      "konsultkostnad",
      "fakturerade_kunder",
      "sjuka_konsulter",
      "fakturerade_deltagare",
      "rorelseresultat",
      "tb_marginal",
      "timpris",
    ]);
    const links = await db.query<{ key: string }>(
      `select dim.key from public.dataset_dimensions dd
       join public.datasets ds on ds.id = dd.dataset_id
       join public.dimensions dim on dim.id = dd.dimension_id
       where ds.key = 'wb_ordrar' order by dim.key`,
    );
    expect(links.rows.map((r) => r.key)).toEqual([
      "niva",
      "ordertyp",
      "ort",
      "underleverantor",
      "verksamhet",
    ]);
  });
});
