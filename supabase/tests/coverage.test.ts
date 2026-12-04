// metric_coverage (migration 0015) covers a month per metric: a sum or snapshot metric only
// where the current upload carries it, a distinct metric only where that upload's base facts
// carry the counted dimension, a ledger metric wherever its dataset has a slice.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ensureValue, rpc, stageAndPublish, valueId } from "./fixtures";
import { createAppUser, createTestDb, type Db } from "./harness";

describe("metric_coverage per metric", () => {
  let db: Db;
  let app: string;

  async function coverage(keys: string[], companies: string[] | null = null) {
    const rows = await rpc<{ metric_key: string; month: Date }>(
      db,
      app,
      `select * from public.metric_coverage($1, $2, 'utfall', '2026-01-01', '2026-12-01')`,
      [keys, companies],
    );
    const out: Record<string, string[]> = Object.fromEntries(keys.map((k) => [k, []]));
    for (const r of rows) out[r.metric_key]!.push(r.month.toISOString().slice(0, 7));
    return out;
  }

  beforeAll(async () => {
    db = await createTestDb();
    app = await createAppUser(db);
    const kund = await ensureValue(db, "kund", "kund a", "Kund A");
    const konsult = await ensureValue(db, "konsult", "2001");
    const krom = await valueId(db, "verksamhet", "krom");
    const perKund = { kund, verksamhet: krom };
    const perKonsult = { kund, konsult, verksamhet: krom };

    // The Månadsavstämning's shape: hours per customer only, March–May.
    await stageAndPublish(db, app, {
      dataset: "ip_timmar",
      slices: ["2026-03", "2026-04", "2026-05"].map((month) => ({
        company: "MBAB" as const,
        month,
      })),
      facts: ["2026-03", "2026-04", "2026-05"].map((month) => ({
        metric: "timmar",
        company: "MBAB",
        month,
        dims: perKund,
        value: 100,
      })),
    });
    // An Intelliplan export per consultant with shifts for June, and a July where the file
    // has hours per consultant but no shift rows (it still carries pass: a real 0).
    await stageAndPublish(db, app, {
      dataset: "ip_timmar",
      slices: ["2026-06", "2026-07"].map((month) => ({ company: "MBAB" as const, month })),
      facts: [
        { metric: "timmar", company: "MBAB", month: "2026-06", dims: perKonsult, value: 8 },
        { metric: "pass", company: "MBAB", month: "2026-06", dims: perKonsult, value: 1 },
        { metric: "timmar", company: "MBAB", month: "2026-07", dims: perKonsult, value: 8 },
      ],
    });
    // A mixed file: per consultant in August, per customer only in September.
    await stageAndPublish(db, app, {
      dataset: "ip_timmar",
      slices: ["2026-08", "2026-09"].map((month) => ({ company: "MBAB" as const, month })),
      facts: [
        { metric: "timmar", company: "MBAB", month: "2026-08", dims: perKonsult, value: 8 },
        { metric: "timmar", company: "MBAB", month: "2026-09", dims: perKund, value: 8 },
      ],
    });
    // SIE rows carry no metric totals; a ledger metric is covered by the slice.
    await stageAndPublish(db, app, {
      dataset: "fx_bokforing",
      slices: [{ company: "MBAB", month: "2026-03" }],
      ledger: [{ company: "MBAB", month: "2026-03", account: 3010, amount: -100 }],
    });
  });
  afterAll(async () => {
    await db.close();
  });

  it("leaves konsulter and pass uncovered where the file has hours per customer only", async () => {
    expect(await coverage(["timmar", "konsulter", "pass", "intakter"])).toEqual({
      timmar: ["2026-03", "2026-04", "2026-05", "2026-06", "2026-07", "2026-08", "2026-09"],
      konsulter: ["2026-06", "2026-07", "2026-08"],
      pass: ["2026-06", "2026-07"],
      intakter: ["2026-03"],
    });
  });

  it("follows the current upload: a per-customer file replacing a month drops konsulter", async () => {
    await stageAndPublish(db, app, {
      dataset: "ip_timmar",
      slices: [{ company: "MBAB", month: "2026-06" }],
      facts: [
        {
          metric: "timmar",
          company: "MBAB",
          month: "2026-06",
          dims: { kund: await valueId(db, "kund", "kund a") },
          value: 90,
        },
      ],
    });
    expect(await coverage(["timmar", "konsulter", "pass"], ["MBAB"])).toEqual({
      timmar: ["2026-03", "2026-04", "2026-05", "2026-06", "2026-07", "2026-08", "2026-09"],
      konsulter: ["2026-07", "2026-08"],
      pass: ["2026-07"],
    });
    expect(await coverage(["timmar"], ["MBR"])).toEqual({ timmar: [] });
  });

  it("stays security invoker with the grants of 0006", async () => {
    const [fn] = (
      await db.query<{ definer: boolean; anon: boolean; authed: boolean; pub: boolean }>(
        `select p.prosecdef as definer,
           has_function_privilege('anon', p.oid, 'execute') as anon,
           has_function_privilege('authenticated', p.oid, 'execute') as authed,
           coalesce(p.proacl::text ~ '[{,]=X', false) as pub
         from pg_proc p join pg_namespace n on n.oid = p.pronamespace
         where n.nspname = 'public' and p.proname = 'metric_coverage'`,
      )
    ).rows;
    expect(fn).toEqual({ definer: false, anon: false, authed: true, pub: false });
  });
});
