-- Built-in import templates for the monthly file pack: Intelliplan's sick-leave report, the
-- Bemanning monthly reconciliation (its hours and its invoicing) and Workbuster's invoices,
-- so their first upload runs without a mapping. Mirrors src/lib/import-ui/builtin-templates.ts
-- (supabase/tests/builtin-templates.test.ts compares the rows with it).
-- Insert-only with fixed ids, so it can also run once more from the SQL editor: a template
-- that is already there, also one edited into a new version since, is left as it is.

-- Intelliplan – sjukfrånvaro (ReportData)
insert into public.import_templates (id, dataset_id, name, kind, current_version,
  header_signature, sheet_hint)
select '00000000-0000-4000-8000-000000000101', ds.id, 'Intelliplan – sjukfrånvaro (ReportData)', 'table', 1,
  '["leveransansvarig_id","leveransansvarig","frånvaroorsak_id","frånvaroorsak","arbetsställe (kund)_id","arbetsställe (kund)","konsult_id","konsult","datum","frånvarotimmar"]'::jsonb, null
from public.datasets ds
where ds.key = 'ip_franvaro'
on conflict (id) do nothing;

insert into public.import_template_versions (template_id, version, config)
values ('00000000-0000-4000-8000-000000000101', 1, '{
  "kind": "table",
  "steps": [
    {
      "op": "classify",
      "column": "frånvaroorsak",
      "into": "sjuktyp",
      "rules": [
        {
          "operator": "starts_with",
          "value": "sjuk lo",
          "label": "Sjuk LO"
        },
        {
          "operator": "starts_with",
          "value": "sjuk uni",
          "label": "Sjuk UNI"
        },
        {
          "operator": "starts_with",
          "value": "sjuk",
          "label": "Sjuk övrigt"
        }
      ],
      "otherwise": "empty",
      "caseSensitive": false
    },
    {
      "op": "filter",
      "column": "sjuktyp",
      "operator": "empty",
      "caseSensitive": false
    },
    {
      "op": "filter",
      "column": "frånvarotimmar",
      "operator": "equals",
      "value": "0",
      "caseSensitive": false
    }
  ],
  "columns": [
    {
      "column": "leveransansvarig_id",
      "type": "text",
      "usage": "ignore",
      "personal": false,
      "keep": false
    },
    {
      "column": "leveransansvarig",
      "type": "text",
      "usage": "ignore",
      "personal": true,
      "keep": false
    },
    {
      "column": "frånvaroorsak_id",
      "type": "text",
      "usage": "ignore",
      "personal": false,
      "keep": true
    },
    {
      "column": "frånvaroorsak",
      "type": "text",
      "usage": "ignore",
      "personal": false,
      "keep": true
    },
    {
      "column": "sjuktyp",
      "type": "text",
      "usage": "dimension",
      "dimensionKey": "franvarotyp",
      "personal": false,
      "keep": true
    },
    {
      "column": "arbetsställe (kund)_id",
      "type": "text",
      "usage": "ignore",
      "personal": false,
      "keep": true
    },
    {
      "column": "arbetsställe (kund)",
      "type": "text",
      "usage": "dimension",
      "dimensionKey": "kund",
      "personal": false,
      "keep": true
    },
    {
      "column": "konsult_id",
      "type": "text",
      "usage": "dimension",
      "dimensionKey": "konsult",
      "personal": false,
      "keep": true
    },
    {
      "column": "konsult",
      "type": "text",
      "usage": "ignore",
      "personal": true,
      "keep": false
    },
    {
      "column": "datum",
      "type": "date",
      "usage": "period",
      "personal": false,
      "keep": true
    },
    {
      "column": "frånvarotimmar",
      "type": "hours",
      "usage": "measure",
      "metricKey": "sjuktimmar",
      "personal": false,
      "keep": true
    }
  ],
  "counters": [
    {
      "kind": "count_rows",
      "metricKey": "sjukpass"
    }
  ],
  "period": {
    "kind": "column",
    "column": "datum"
  },
  "company": {
    "kind": "fixed",
    "company": "MBAB"
  },
  "scenario": "utfall"
}'::jsonb)
on conflict (template_id, version) do nothing;

-- Bemanning – månadsavstämning (timmar)
insert into public.import_templates (id, dataset_id, name, kind, current_version,
  header_signature, sheet_hint)
select '00000000-0000-4000-8000-000000000102', ds.id, 'Bemanning – månadsavstämning (timmar)', 'table', 1,
  '["kund","år/månad","timmar","inkomst","lön","kostnad","tb 1","tb 1 (%)","faktor"]'::jsonb, null
from public.datasets ds
where ds.key = 'ip_timmar'
on conflict (id) do nothing;

insert into public.import_template_versions (template_id, version, config)
values ('00000000-0000-4000-8000-000000000102', 1, '{
  "kind": "table",
  "steps": [
    {
      "op": "constant",
      "column": "verksamhet",
      "value": "Bemanning"
    }
  ],
  "columns": [
    {
      "column": "kund",
      "type": "text",
      "usage": "dimension",
      "dimensionKey": "kund",
      "personal": false,
      "keep": true
    },
    {
      "column": "år/månad",
      "type": "date",
      "usage": "period",
      "personal": false,
      "keep": true
    },
    {
      "column": "timmar",
      "type": "hours",
      "usage": "measure",
      "metricKey": "timmar",
      "personal": false,
      "keep": true
    },
    {
      "column": "inkomst",
      "type": "amount",
      "usage": "ignore",
      "personal": false,
      "keep": true
    },
    {
      "column": "lön",
      "type": "amount",
      "usage": "ignore",
      "personal": false,
      "keep": true
    },
    {
      "column": "kostnad",
      "type": "amount",
      "usage": "ignore",
      "personal": false,
      "keep": true
    },
    {
      "column": "tb 1",
      "type": "amount",
      "usage": "ignore",
      "personal": false,
      "keep": true
    },
    {
      "column": "tb 1 (%)",
      "type": "percent",
      "usage": "ignore",
      "personal": false,
      "keep": true
    },
    {
      "column": "faktor",
      "type": "number",
      "usage": "ignore",
      "personal": false,
      "keep": true
    },
    {
      "column": "verksamhet",
      "type": "text",
      "usage": "dimension",
      "dimensionKey": "verksamhet",
      "personal": false,
      "keep": true
    }
  ],
  "counters": [],
  "period": {
    "kind": "column",
    "column": "år/månad"
  },
  "company": {
    "kind": "fixed",
    "company": "MBAB"
  },
  "scenario": "utfall"
}'::jsonb)
on conflict (template_id, version) do nothing;

-- Bemanning – månadsavstämning (fakturerat, lön, kostnad)
insert into public.import_templates (id, dataset_id, name, kind, current_version,
  header_signature, sheet_hint)
select '00000000-0000-4000-8000-000000000103', ds.id, 'Bemanning – månadsavstämning (fakturerat, lön, kostnad)', 'table', 1,
  '["kund","år/månad","timmar","inkomst","lön","kostnad","tb 1","tb 1 (%)","faktor"]'::jsonb, null
from public.datasets ds
where ds.key = 'ip_fakturering'
on conflict (id) do nothing;

insert into public.import_template_versions (template_id, version, config)
values ('00000000-0000-4000-8000-000000000103', 1, '{
  "kind": "table",
  "steps": [],
  "columns": [
    {
      "column": "kund",
      "type": "text",
      "usage": "dimension",
      "dimensionKey": "kund",
      "personal": false,
      "keep": true
    },
    {
      "column": "år/månad",
      "type": "date",
      "usage": "period",
      "personal": false,
      "keep": true
    },
    {
      "column": "timmar",
      "type": "hours",
      "usage": "ignore",
      "personal": false,
      "keep": true
    },
    {
      "column": "inkomst",
      "type": "amount",
      "usage": "measure",
      "metricKey": "fakturerat_ip",
      "personal": false,
      "keep": true
    },
    {
      "column": "lön",
      "type": "amount",
      "usage": "measure",
      "metricKey": "lonekostnad",
      "personal": false,
      "keep": true
    },
    {
      "column": "kostnad",
      "type": "amount",
      "usage": "measure",
      "metricKey": "konsultkostnad",
      "personal": false,
      "keep": true
    },
    {
      "column": "tb 1",
      "type": "amount",
      "usage": "ignore",
      "personal": false,
      "keep": true
    },
    {
      "column": "tb 1 (%)",
      "type": "percent",
      "usage": "ignore",
      "personal": false,
      "keep": true
    },
    {
      "column": "faktor",
      "type": "number",
      "usage": "ignore",
      "personal": false,
      "keep": true
    }
  ],
  "counters": [],
  "period": {
    "kind": "column",
    "column": "år/månad"
  },
  "company": {
    "kind": "fixed",
    "company": "MBAB"
  },
  "scenario": "utfall"
}'::jsonb)
on conflict (template_id, version) do nothing;

-- Workbuster – fakturor
insert into public.import_templates (id, dataset_id, name, kind, current_version,
  header_signature, sheet_hint)
select '00000000-0000-4000-8000-000000000104', ds.id, 'Workbuster – fakturor', 'table', 1,
  '["genomförandereferens","fakturanummer","ordernummer","period","fakturadatum","förfallodatum","fakturerat belopp (exkl. moms)","fakturerat belopp (inkl. moms)","varav moms","betalningsstatus","deltagandegrad","projekt","ansvarig coach","avsändare","mottagare","underleverantör"]'::jsonb, 'Fakturor'
from public.datasets ds
where ds.key = 'wb_ordrar'
on conflict (id) do nothing;

insert into public.import_template_versions (template_id, version, config)
values ('00000000-0000-4000-8000-000000000104', 1, '{
  "kind": "table",
  "steps": [
    {
      "op": "split",
      "column": "period",
      "mode": "delimiter",
      "delimiter": " - ",
      "into": [
        "periodstart",
        "periodslut"
      ]
    },
    {
      "op": "classify",
      "column": "projekt",
      "into": "verksamhet",
      "rules": [
        {
          "operator": "contains",
          "value": "rom2",
          "label": "ROM2"
        },
        {
          "operator": "starts_with",
          "value": "kvl",
          "label": "KVL"
        },
        {
          "operator": "starts_with",
          "value": "miljonbemanning",
          "label": "KROM"
        }
      ],
      "otherwise": "keep",
      "caseSensitive": false
    },
    {
      "op": "classify",
      "column": "projekt",
      "into": "nivå",
      "rules": [
        {
          "operator": "contains",
          "value": "nivå a",
          "label": "A"
        },
        {
          "operator": "contains",
          "value": "nivå b",
          "label": "B"
        },
        {
          "operator": "contains",
          "value": "nivå c",
          "label": "C"
        }
      ],
      "otherwise": "empty",
      "caseSensitive": false
    }
  ],
  "columns": [
    {
      "column": "genomförandereferens",
      "type": "text",
      "usage": "case_key",
      "personal": false,
      "keep": true
    },
    {
      "column": "fakturanummer",
      "type": "text",
      "usage": "ignore",
      "personal": false,
      "keep": false
    },
    {
      "column": "ordernummer",
      "type": "text",
      "usage": "ignore",
      "personal": true,
      "keep": false
    },
    {
      "column": "periodstart",
      "type": "date",
      "usage": "period",
      "personal": false,
      "keep": true
    },
    {
      "column": "periodslut",
      "type": "date",
      "usage": "ignore",
      "personal": false,
      "keep": true
    },
    {
      "column": "fakturadatum",
      "type": "date",
      "usage": "ignore",
      "personal": false,
      "keep": true
    },
    {
      "column": "förfallodatum",
      "type": "date",
      "usage": "ignore",
      "personal": false,
      "keep": true
    },
    {
      "column": "fakturerat belopp (exkl. moms)",
      "type": "amount",
      "usage": "measure",
      "metricKey": "af_intakt",
      "personal": false,
      "keep": true
    },
    {
      "column": "fakturerat belopp (inkl. moms)",
      "type": "amount",
      "usage": "ignore",
      "personal": false,
      "keep": true
    },
    {
      "column": "varav moms",
      "type": "amount",
      "usage": "ignore",
      "personal": false,
      "keep": true
    },
    {
      "column": "betalningsstatus",
      "type": "text",
      "usage": "ignore",
      "personal": false,
      "keep": true
    },
    {
      "column": "deltagandegrad",
      "type": "number",
      "usage": "ignore",
      "personal": false,
      "keep": true
    },
    {
      "column": "projekt",
      "type": "text",
      "usage": "ignore",
      "personal": false,
      "keep": true
    },
    {
      "column": "nivå",
      "type": "text",
      "usage": "dimension",
      "dimensionKey": "niva",
      "personal": false,
      "keep": true
    },
    {
      "column": "verksamhet",
      "type": "text",
      "usage": "dimension",
      "dimensionKey": "verksamhet",
      "personal": false,
      "keep": true
    },
    {
      "column": "ansvarig coach",
      "type": "text",
      "usage": "ignore",
      "personal": true,
      "keep": false
    },
    {
      "column": "avsändare",
      "type": "text",
      "usage": "company",
      "personal": false,
      "keep": true
    },
    {
      "column": "mottagare",
      "type": "text",
      "usage": "ignore",
      "personal": false,
      "keep": true
    },
    {
      "column": "underleverantör",
      "type": "text",
      "usage": "dimension",
      "dimensionKey": "underleverantor",
      "personal": false,
      "keep": true
    }
  ],
  "counters": [
    {
      "kind": "count_distinct",
      "metricKey": "fakturerade_deltagare",
      "column": "genomförandereferens",
      "positiveOf": "af_intakt"
    }
  ],
  "period": {
    "kind": "column",
    "column": "periodstart"
  },
  "company": {
    "kind": "column",
    "column": "avsändare",
    "mapping": {}
  },
  "scenario": "utfall"
}'::jsonb)
on conflict (template_id, version) do nothing;
