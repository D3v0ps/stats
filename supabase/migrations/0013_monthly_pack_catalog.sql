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
