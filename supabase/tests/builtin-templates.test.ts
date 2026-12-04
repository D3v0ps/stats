// Migration 0014 seeds the built-in import templates. The rows must read back as exactly
// src/lib/import-ui/builtin-templates.ts, through the same conversion the app uses, and the
// migration must be safe to run again from the SQL editor of a project where the templates
// were already edited.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { TemplateConfigSchema } from "@/lib/contracts/pipeline";
import { toStoredTemplate } from "@/lib/db/repo/templates";
import type { Tables } from "@/lib/db/types";
import { BUILTIN_TEMPLATES } from "@/lib/import-ui/builtin-templates";
import { createTestDb, MIGRATIONS_DIR, type Db } from "./harness";

const SQL = readFileSync(join(MIGRATIONS_DIR, "0014_builtin_templates.sql"), "utf8");

type TemplateRow = Tables<"import_templates"> & { dataset_key: string };
type VersionRow = Pick<Tables<"import_template_versions">, "template_id" | "version" | "config">;

async function seeded(db: Db) {
  const templates = await db.query<TemplateRow>(
    `select t.*, d.key as dataset_key
     from public.import_templates t join public.datasets d on d.id = t.dataset_id
     order by t.id`,
  );
  const versions = await db.query<VersionRow>(
    `select template_id, version, config from public.import_template_versions
     order by template_id, version`,
  );
  return { templates: templates.rows, versions: versions.rows };
}

describe("migration 0014 (built-in import templates)", () => {
  let db: Db;
  beforeAll(async () => {
    db = await createTestDb();
  });
  afterAll(async () => {
    await db.close();
  });

  it("seeds exactly BUILTIN_TEMPLATES, read back as the app reads a template", async () => {
    const { templates, versions } = await seeded(db);
    expect(templates.map((t) => t.id)).toEqual(BUILTIN_TEMPLATES.map((t) => t.id).sort());
    for (const builtin of BUILTIN_TEMPLATES) {
      const row = templates.find((t) => t.id === builtin.id)!;
      const version = versions.find((v) => v.template_id === builtin.id)!;
      expect(row.current_version).toBe(version.version);
      expect(TemplateConfigSchema.parse(version.config)).toEqual(builtin.config);
      const stored = toStoredTemplate(row, row.dataset_key, version);
      expect({ ...stored, createdAt: undefined, updatedAt: undefined }).toEqual({
        ...builtin,
        kind: builtin.config.kind,
      });
    }
  });

  it("only inserts: no update, delete or truncate", () => {
    const statements = SQL.replace(/--.*$/gm, "");
    expect(statements).not.toMatch(/\b(update|delete|truncate|drop|alter)\b/i);
  });

  it("leaves templates that are there as they are when it runs again", async () => {
    const id = BUILTIN_TEMPLATES[0]!.id;
    await db.exec(`
      insert into public.import_template_versions (template_id, version, config)
        select template_id, 2, config from public.import_template_versions
        where template_id = '${id}' and version = 1;
      update public.import_templates set current_version = 2, name = 'Sjuk (egen)'
        where id = '${id}';
    `);
    const before = await seeded(db);
    await db.exec(SQL);
    expect(await seeded(db)).toEqual(before);
  });
});
