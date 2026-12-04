// Writes the SQL-editor scripts in supabase/manual: consecutive migrations concatenated into
// one transaction that also records them in Supabase's migration history, the way the hosted
// project was migrated (the Supabase connector holds any statement containing DELETE for a
// confirmation the cloud session cannot give). The files are generated, never edited by hand;
// supabase/tests/manual-bundles.test.ts checks they equal a fresh rendering.
//
//   node --experimental-strip-types scripts/manual-sql.ts
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const MIGRATIONS = join(ROOT, "supabase/migrations");
const MANUAL = join(ROOT, "supabase/manual");

/**
 * The hosted project records migration N as version 20261012200000 + (N - 5): the first script
 * applied 0005-0010 as …200000-…200005, so 0011 is …200006 and later migrations follow on.
 */
const FIRST_VERSION = 20261012200000n;
const FIRST_NUMBER = 5;

interface Bundle {
  from: number;
  to: number;
  /** Why this script exists, as comment lines below the title. */
  why: string[];
}

export const BUNDLES: readonly Bundle[] = [
  {
    from: 5,
    to: 10,
    why: [
      "Why: the Supabase connector asks for a confirmation on any statement containing DELETE",
      "(even inside a function body), and that confirmation cannot be answered from the cloud",
      "session. Run this whole file once in Supabase > SQL Editor > New query > Run.",
    ],
  },
  {
    from: 12,
    to: 14,
    why: [
      "Why: the hosted project is migrated from the SQL editor (see apply-0005-0010.sql); 0011",
      "must already be applied. The statements leave rows that are already there alone, so the",
      "file can safely run again. Run it in Supabase > SQL Editor > New query > Run.",
    ],
  },
];

const pad4 = (n: number) => String(n).padStart(4, "0");
const RULE = `-- ${"=".repeat(67)}`;

export function bundleFile(b: Pick<Bundle, "from" | "to">): string {
  return `apply-${pad4(b.from)}-${pad4(b.to)}.sql`;
}

export function migrationVersion(n: number): string {
  return String(FIRST_VERSION + BigInt(n - FIRST_NUMBER));
}

function migrationNames(from: number, to: number): string[] {
  const files = readdirSync(MIGRATIONS);
  const names: string[] = [];
  for (let n = from; n <= to; n++) {
    const found = files.filter((f) => f.startsWith(`${pad4(n)}_`) && f.endsWith(".sql"));
    if (found.length !== 1) throw new Error(`expected one migration ${pad4(n)}_*.sql`);
    names.push(found[0]!.replace(/\.sql$/, ""));
  }
  return names;
}

export function renderBundle(b: Bundle): string {
  const names = migrationNames(b.from, b.to);
  const out = [
    `-- MB Stats: migrations ${pad4(b.from)}-${pad4(b.to)} in one script for the Supabase SQL editor.`,
    "-- Generated from supabase/migrations by concatenation (do not edit by hand).",
    ...b.why.map((line) => `-- ${line}`),
    "-- It runs in one transaction: either everything is applied or nothing is.",
    "",
    "begin;",
    "",
  ].join("\n");
  const body = names
    .map(
      (name) =>
        `${RULE}\n-- ${name}\n${RULE}\n\n${readFileSync(join(MIGRATIONS, `${name}.sql`), "utf8")}\n`,
    )
    .join("");
  const versions = names
    .map((name, i) => `  ('${migrationVersion(b.from + i)}', '${name}')`)
    .join(",\n");
  return (
    `${out}\n${body}` +
    "-- Record the migrations in Supabase's migration history (same as the CLI/connector would).\n" +
    "insert into supabase_migrations.schema_migrations (version, name) values\n" +
    `${versions}\n` +
    "on conflict (version) do nothing;\n\n" +
    "commit;\n"
  );
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  for (const b of BUNDLES) {
    const file = bundleFile(b);
    writeFileSync(join(MANUAL, file), renderBundle(b));
    console.log(`wrote supabase/manual/${file}`);
  }
}
