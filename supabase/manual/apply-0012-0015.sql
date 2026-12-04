-- MB Stats: migrations 0012-0015 in one script for the Supabase SQL editor.
-- Generated from supabase/migrations by concatenation (do not edit by hand).
-- Why: the hosted project is migrated from the SQL editor (see apply-0005-0010.sql); 0011
-- must already be applied. The statements leave rows that are already there alone, so the
-- file can safely run again. Run it in Supabase > SQL Editor > New query > Run.
-- It runs in one transaction: either everything is applied or nothing is.

begin;

-- ===================================================================
-- 0012_monthly_pack
-- ===================================================================

-- The monthly file pack (SIE, Månadsavstämning, Intelliplan sick leave, Workbuster), part A:
-- the closing accounts 8990 Resultat and 8999 Årets resultat leave the result.
--
-- 8999 carries the negative of a closed year's result, so with it the full-year result is 0
-- and December holds the year's result twice over. Ledger rows keep these accounts (they
-- still reconcile with #RES); only the account groups stop at 8989.
--
-- Idempotent and safe to run in the SQL editor: a range or description already edited in
-- Inställningar is left as it is.

update public.account_group_ranges set to_account = 8989
where (group_key, from_account, to_account) in (('bokslut_skatt', 8800, 8999), ('resultat', 3000, 8999));

update public.metrics
set description = 'Periodens resultat, konto 3000–8989 (utan bokslutets årets resultat 8990–8999).'
where key = 'resultat' and description = 'Periodens resultat, konto 3000–8999.';

-- ===================================================================
-- 0013_monthly_pack_catalog
-- ===================================================================

-- The monthly file pack (SIE, Månadsavstämning, Intelliplan sick leave, Workbuster invoices):
-- the account group, dimensions and metrics it needs. Mirrors the entries appended to
-- src/lib/contracts/catalog.ts (supabase/tests/seed.test.ts compares every field).
-- Idempotent and insert-only, so it can also be run once in the SQL editor of a project
-- where any of these were already added by hand: existing rows are left as they are.

-- Rörelseresultat (3000–7999) as an account group, with its kontogrupp value for budgets.
insert into public.account_groups (key, name, sign, sort)
values ('rorelseresultat', 'Rörelseresultat', -1, 11)
on conflict (key) do nothing;

insert into public.account_group_ranges (group_key, from_account, to_account)
select 'rorelseresultat', 3000, 7999
where not exists (
  select 1 from public.account_group_ranges where group_key = 'rorelseresultat'
);

insert into public.dimension_values (dimension_id, code, label, sort)
select dim.id, 'rorelseresultat', 'Rörelseresultat', 11
from public.dimensions dim
where dim.key = 'kontogrupp'
on conflict (dimension_id, code) do nothing;

-- Workbuster invoices: nivå (A/B/C) and underleverantör.
insert into public.dimensions (key, label, is_personal, unknown_policy) values
  ('niva', 'Nivå', false, 'auto_create'),
  ('underleverantor', 'Underleverantör', false, 'auto_create')
on conflict (key) do nothing;

insert into public.dataset_dimensions (dataset_id, dimension_id)
select ds.id, dim.id
from (values
  ('wb_ordrar', 'niva'),
  ('wb_ordrar', 'underleverantor')
) as v (dataset_key, dimension_key)
join public.datasets ds on ds.key = v.dataset_key
join public.dimensions dim on dim.key = v.dimension_key
on conflict do nothing;

-- One statement per metric, in catalog order, so distinct metrics can look up their
-- base metric.
insert into public.metrics (key, name, unit, kind, dataset_id, higher_is_better, decimals,
  description, headline_subject, snapshot_rollup, base_metric_id, distinct_dimension_id,
  account_group_key, formula, is_system)
select 'konsultkostnad', 'Konsultkostnad', 'kr', 'sum',
  (select id from public.datasets where key = 'ip_fakturering'),
  false, 0,
  'Lön inklusive arbetsgivaravgifter och andra lönekostnader för konsulterna (Kostnad i månadsavstämningen).',
  'KONSULTKOSTNADEN', null,
  null,
  null,
  null, null, true
on conflict (key) do nothing;
insert into public.metrics (key, name, unit, kind, dataset_id, higher_is_better, decimals,
  description, headline_subject, snapshot_rollup, base_metric_id, distinct_dimension_id,
  account_group_key, formula, is_system)
select 'fakturerade_kunder', 'Fakturerade kunder', 'st', 'distinct',
  (select id from public.datasets where key = 'ip_fakturering'),
  true, 0,
  'Unika kunder med fakturerat belopp i perioden.',
  'KUNDERNA', null,
  (select id from public.metrics where key = 'fakturerat_ip'),
  (select id from public.dimensions where key = 'kund'),
  null, null, true
on conflict (key) do nothing;
insert into public.metrics (key, name, unit, kind, dataset_id, higher_is_better, decimals,
  description, headline_subject, snapshot_rollup, base_metric_id, distinct_dimension_id,
  account_group_key, formula, is_system)
select 'sjuka_konsulter', 'Sjuka konsulter', 'st', 'distinct',
  (select id from public.datasets where key = 'ip_franvaro'),
  false, 0,
  'Unika konsulter (räknas på konsult-id) med sjuktimmar i perioden.',
  'DE SJUKA KONSULTERNA', null,
  (select id from public.metrics where key = 'sjuktimmar'),
  (select id from public.dimensions where key = 'konsult'),
  null, null, true
on conflict (key) do nothing;
insert into public.metrics (key, name, unit, kind, dataset_id, higher_is_better, decimals,
  description, headline_subject, snapshot_rollup, base_metric_id, distinct_dimension_id,
  account_group_key, formula, is_system)
select 'fakturerade_deltagare', 'Fakturerade deltagare', 'st', 'snapshot',
  (select id from public.datasets where key = 'wb_ordrar'),
  true, 0,
  'Unika deltagare med fakturerat belopp över noll för månaden. Räknas i webbläsaren; deltagarens referens sparas aldrig. Snitt per månad för längre perioder.',
  'DE FAKTURERADE DELTAGARNA', 'avg',
  null,
  null,
  null, null, true
on conflict (key) do nothing;
insert into public.metrics (key, name, unit, kind, dataset_id, higher_is_better, decimals,
  description, headline_subject, snapshot_rollup, base_metric_id, distinct_dimension_id,
  account_group_key, formula, is_system)
select 'rorelseresultat', 'Rörelseresultat', 'kr', 'ledger',
  (select id from public.datasets where key = 'fx_bokforing'),
  true, 0,
  'Konto 3000–7999.',
  'RÖRELSERESULTATET', null,
  null,
  null,
  'rorelseresultat', null, true
on conflict (key) do nothing;
insert into public.metrics (key, name, unit, kind, dataset_id, higher_is_better, decimals,
  description, headline_subject, snapshot_rollup, base_metric_id, distinct_dimension_id,
  account_group_key, formula, is_system)
select 'tb1', 'Täckningsbidrag (TB1)', 'kr', 'formula',
  null,
  true, 0,
  'Fakturerat (Intelliplan) − konsultkostnad.',
  'TÄCKNINGSBIDRAGET', null,
  null,
  null,
  null, 'fakturerat_ip - konsultkostnad', true
on conflict (key) do nothing;
insert into public.metrics (key, name, unit, kind, dataset_id, higher_is_better, decimals,
  description, headline_subject, snapshot_rollup, base_metric_id, distinct_dimension_id,
  account_group_key, formula, is_system)
select 'tb_marginal', 'TB-marginal', 'pct', 'formula',
  null,
  true, 1,
  'TB1 ÷ fakturerat.',
  'TB-MARGINALEN', null,
  null,
  null,
  null, '(fakturerat_ip - konsultkostnad) / fakturerat_ip * 100', true
on conflict (key) do nothing;
insert into public.metrics (key, name, unit, kind, dataset_id, higher_is_better, decimals,
  description, headline_subject, snapshot_rollup, base_metric_id, distinct_dimension_id,
  account_group_key, formula, is_system)
select 'timpris', 'Fakturerat per timme', 'kr', 'formula',
  null,
  true, 0,
  'Fakturerat (Intelliplan) ÷ fakturerade timmar.',
  'TIMPRISET', null,
  null,
  null,
  null, 'fakturerat_ip / timmar', true
on conflict (key) do nothing;

-- ===================================================================
-- 0014_builtin_templates
-- ===================================================================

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

-- ===================================================================
-- 0015_metric_coverage
-- ===================================================================

-- Coverage per metric instead of per dataset. A dataset can be fed by files that carry
-- different metrics: the Månadsavstämning publishes ip_timmar slices with hours per customer
-- only, no consultant and no shift count. Counting those slices as coverage for every
-- ip_timmar metric turned "no data" into a false 0 for konsulter and pass.
--
-- A current slice now covers
-- * a sum or snapshot metric only when its upload carries that metric: uploads.totals lists
--   every metric the file produced, so a month of such a file without rows of the metric is
--   still a real 0,
-- * a distinct metric only when the upload's base-metric facts for that company and month
--   carry the counted dimension,
-- * a ledger metric as before: a SIE file covers every account group.
-- Formula metrics have no coverage of their own.
--
-- Idempotent and safe to run in the SQL editor.

create or replace function public.metric_coverage(
  p_metric_keys text[],
  p_company_codes text[],
  p_scenario text,
  p_from date,
  p_to date
)
returns table (metric_key text, month date)
language plpgsql
stable
security invoker
set search_path = ''
as $$
#variable_conflict use_column
begin
  perform private.assert_app_user();

  return query
  select m.key, s.month
  from public.metrics m
  join public.upload_slices s on s.dataset_id = m.dataset_id and s.is_current
  join public.uploads u on u.id = s.upload_id
  join public.companies c on c.id = s.company_id
  left join public.dimensions dd on dd.id = m.distinct_dimension_id
  where m.key = any (p_metric_keys)
    and m.kind <> 'formula'
    and s.scenario = coalesce(p_scenario, 'utfall')
    and s.month between p_from and p_to
    and (p_company_codes is null or c.code = any (p_company_codes))
    and case m.kind
      when 'ledger' then true
      when 'distinct' then exists (
        select 1
        from public.metric_values v
        where v.metric_id = m.base_metric_id
          and v.month = s.month
          and v.company_id = s.company_id
          and v.upload_id = s.upload_id
          and v.dims ? dd.key
      )
      else u.totals @> jsonb_build_array(jsonb_build_object('metricKey', m.key))
    end
  group by 1, 2
  order by 1, 2;
end;
$$;

revoke execute on function public.metric_coverage(text[], text[], text, date, date)
  from public, anon;
grant execute on function public.metric_coverage(text[], text[], text, date, date)
  to authenticated;

-- Record the migrations in Supabase's migration history (same as the CLI/connector would).
insert into supabase_migrations.schema_migrations (version, name) values
  ('20261012200007', '0012_monthly_pack'),
  ('20261012200008', '0013_monthly_pack_catalog'),
  ('20261012200009', '0014_builtin_templates'),
  ('20261012200010', '0015_metric_coverage')
on conflict (version) do nothing;

commit;
