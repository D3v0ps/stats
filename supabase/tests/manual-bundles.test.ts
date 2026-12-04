// The SQL-editor scripts in supabase/manual are the migrations concatenated by
// scripts/manual-sql.ts, never edited by hand. The 0012-0015 script must turn a database at
// 0011 into what the migrations give, record the versions that continue the hosted numbering,
// and be safe to run a second time.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { BUNDLES, bundleFile, migrationVersion, renderBundle } from "../../scripts/manual-sql";
import { createTestDb, MIGRATIONS_DIR, migrationFiles, type Db } from "./harness";

const MANUAL = fileURLToPath(new URL("../manual/", import.meta.url));
const STUBS = readFileSync(fileURLToPath(new URL("./stubs.sql", import.meta.url)), "utf8");
const read = (file: string) => readFileSync(join(MANUAL, file), "utf8");

/** What 0012-0015 touch, without timestamps. */
async function snapshot(db: Db): Promise<unknown> {
  const q = async (sql: string) => (await db.query(sql)).rows;
  return {
    groups: await q("select * from public.account_groups order by key"),
    ranges: await q("select * from public.account_group_ranges order by id"),
    dimensions: await q("select * from public.dimensions order by id"),
    links: await q("select * from public.dataset_dimensions order by 1, 2"),
    values: await q(
      "select id, dimension_id, code, label, sort from public.dimension_values order by id",
    ),
    metrics: await q("select * from public.metrics order by id"),
    templates: await q(
      `select id, dataset_id, name, kind, current_version, header_signature, sheet_hint
       from public.import_templates order by id`,
    ),
    versions: await q(
      "select template_id, version, config from public.import_template_versions order by 1, 2",
    ),
    coverage: await q(
      `select pg_get_functiondef(p.oid) as def, p.proacl::text as acl
       from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where n.nspname = 'public' and p.proname = 'metric_coverage'`,
    ),
  };
}

describe("SQL-editor scripts", () => {
  it.each(BUNDLES.map((b) => [bundleFile(b), b] as const))(
    "%s equals the migrations it bundles",
    (file, bundle) => {
      expect(read(file)).toBe(renderBundle(bundle));
    },
  );

  it("record versions that continue the hosted numbering", () => {
    const recorded = BUNDLES.flatMap((b) =>
      [...read(bundleFile(b)).matchAll(/\('(\d{14})', '(\d{4})_[a-z0-9_]+'\)/g)].map(
        ([, version, n]) => [Number(n), version] as const,
      ),
    );
    expect(recorded.slice(0, 6)).toEqual(
      [5, 6, 7, 8, 9, 10].map((n, i) => [n, `2026101220000${i}`]),
    );
    for (const [n, version] of recorded) expect(version).toBe(migrationVersion(n));
    expect(recorded.map(([n]) => n)).toEqual([5, 6, 7, 8, 9, 10, 12, 13, 14, 15]);
  });
});

describe("apply-0012-0015.sql on a database at 0011", () => {
  let db: PGlite;
  let migrated: Db;
  beforeAll(async () => {
    db = new PGlite();
    await db.exec(STUBS);
    await db.exec(`
      create schema supabase_migrations;
      create table supabase_migrations.schema_migrations (
        version text primary key, statements text[], name text
      );
    `);
    for (const file of migrationFiles().filter((f) => f < "0012")) {
      await db.exec(readFileSync(join(MIGRATIONS_DIR, file), "utf8"));
    }
    migrated = await createTestDb();
  });
  afterAll(async () => {
    await db.close();
    await migrated.close();
  });

  it("gives what the migrations give and records 0012-0015", async () => {
    await db.exec(read("apply-0012-0015.sql"));
    expect(await snapshot(db)).toEqual(await snapshot(migrated));
    const history = await db.query<{ version: string; name: string }>(
      "select version, name from supabase_migrations.schema_migrations order by version",
    );
    expect(history.rows).toEqual([
      { version: "20261012200007", name: "0012_monthly_pack" },
      { version: "20261012200008", name: "0013_monthly_pack_catalog" },
      { version: "20261012200009", name: "0014_builtin_templates" },
      { version: "20261012200010", name: "0015_metric_coverage" },
    ]);
  });

  it("changes nothing when it runs again", async () => {
    const before = await snapshot(db);
    await db.exec(read("apply-0012-0015.sql"));
    expect(await snapshot(db)).toEqual(before);
  });
});
