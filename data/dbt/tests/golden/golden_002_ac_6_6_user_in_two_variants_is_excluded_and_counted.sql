{{ config(enabled=var('golden', false)) }}
-- 002/AC-6.6: u05 saw both variants. It stays in experiment_assignments flagged, without a
-- variant, has no metric rows and is counted in `excluded`. u07 saw the same variant twice and
-- is not excluded.
select 'u05 not flagged' as failure from {{ ref('experiment_assignments') }}
where user_id = 'u05' and (not is_excluded or variant_key is not null or variant_count <> 2)
union all
select 'u05 missing' from (select count(*) as c from {{ ref('experiment_assignments') }} where user_id = 'u05') where c <> 1
union all
select 'u05 has metrics' from {{ ref('experiment_user_metrics') }} where user_id = 'u05'
union all
select 'u07 excluded' from {{ ref('experiment_assignments') }}
where user_id = 'u07' and (is_excluded or variant_key <> 'treatment'
  or first_exposure_at <> timestamp '2026-01-10 10:00:00 UTC')
union all
select 'excluded count' from {{ ref('experiment_variant_stats') }} where excluded <> 1
