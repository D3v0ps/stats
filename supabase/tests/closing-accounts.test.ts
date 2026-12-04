// Migration 0012 part A: the closing accounts 8990–8999 leave resultat and bokslut_skatt, a
// ledger with a closed year no longer zeroes its result, and re-running the migration never
// overwrites a range or description that was edited in Inställningar.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { rpc, stageAndPublish } from "./fixtures";
import { createAppUser, createTestDb, MIGRATIONS_DIR, type Db } from "./harness";

const MIGRATION = readFileSync(join(MIGRATIONS_DIR, "0012_monthly_pack.sql"), "utf8");
const SEEDED_DESCRIPTION = "Periodens resultat, konto 3000–8999.";

describe("0012 part A: closing accounts", () => {
  let db: Db;
  let app: string;
  beforeAll(async () => {
    db = await createTestDb();
    app = await createAppUser(db);
  });
  afterAll(async () => {
    await db.close();
  });

  const ranges = async (group: string) =>
    (
      await db.query<{ from_account: number; to_account: number }>(
        `select from_account, to_account from public.account_group_ranges
         where group_key = $1 order by id`,
        [group],
      )
    ).rows.map((r) => [r.from_account, r.to_account]);
  const description = async () =>
    (
      await db.query<{ description: string }>(
        `select description from public.metrics where key = 'resultat'`,
      )
    ).rows[0]?.description;

  it("leaves a closed year's result intact", async () => {
    await stageAndPublish(db, app, {
      dataset: "fx_bokforing",
      file: "sie-closed-year",
      slices: [{ company: "MBAB", month: "2024-12" }],
      ledger: [
        { company: "MBAB", month: "2024-12", account: 3010, amount: -1000 },
        { company: "MBAB", month: "2024-12", account: 7010, amount: 700 },
        { company: "MBAB", month: "2024-12", account: 8910, amount: 50 },
        // The year's result moved to equity: −(1000 − 700 − 50).
        { company: "MBAB", month: "2024-12", account: 8999, amount: 250 },
      ],
    });
    const rows = await rpc<{ group_key: string; value: string }>(
      db,
      app,
      `select group_key, value from public.ledger_monthly($1, $2, $3, $4, $5)`,
      [["resultat", "bokslut_skatt"], ["MBAB"], "2024-12-01", "2024-12-01", []],
    );
    expect(Object.fromEntries(rows.map((r) => [r.group_key, Number(r.value)]))).toEqual({
      resultat: 250,
      bokslut_skatt: -50,
    });
  });

  it("updates the seeded ranges and description", async () => {
    await db.exec(`
      update public.account_group_ranges set to_account = 8999
      where group_key in ('resultat', 'bokslut_skatt');
      update public.metrics set description = '${SEEDED_DESCRIPTION}' where key = 'resultat';
    `);
    await db.exec(MIGRATION);
    expect(await ranges("resultat")).toEqual([[3000, 8989]]);
    expect(await ranges("bokslut_skatt")).toEqual([[8800, 8989]]);
    expect(await description()).toMatch(/^Periodens resultat, konto 3000–8989/);
  });

  it("is a no-op when the ranges or the description were already edited", async () => {
    await db.exec(`
      update public.account_group_ranges set to_account = 8899 where group_key = 'resultat';
      update public.metrics set description = 'Egen beskrivning.' where key = 'resultat';
    `);
    const before = await ranges("bokslut_skatt");
    await db.exec(MIGRATION);
    await db.exec(MIGRATION);
    expect(await ranges("resultat")).toEqual([[3000, 8899]]);
    expect(await ranges("bokslut_skatt")).toEqual(before);
    expect(await description()).toBe("Egen beskrivning.");
  });
});
