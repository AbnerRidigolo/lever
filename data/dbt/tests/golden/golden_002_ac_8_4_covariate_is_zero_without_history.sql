{{ config(enabled=var('golden', false)) }}
-- 002/AC-8.4: u06 has no events before its first exposure; it is kept with covariate 0 (not
-- null) for conversion and mean. u04's purchase 20 days before exposure is outside the 14-day
-- pre-period, so its covariate is 0 too.
select 'missing user' as failure from (
  select count(*) as c from {{ ref('experiment_user_metrics') }}
  where user_id in ('u06', 'u04') and metric_type in ('conversion', 'mean')
) where c <> 4
union all
select 'non-zero covariate' from {{ ref('experiment_user_metrics') }}
where user_id in ('u06', 'u04') and metric_type in ('conversion', 'mean')
  and (x is null or x <> 0)
