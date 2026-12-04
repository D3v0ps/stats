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
