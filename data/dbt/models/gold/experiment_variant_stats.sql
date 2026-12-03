{{ config(properties={'partitioning': "ARRAY['experiment_id']"}) }}
-- Sufficient statistics per experiment, environment, variant and metric (section 8.2,
-- 002/FR-008), the input of variantStatsSchema. Only sums: tests, intervals and p-values are
-- the author's (packages/stats). Every configured variant has a row, with n = 0 when nobody
-- was exposed, so the SRM check sees it; `weight_bps` is the configured weight and `excluded`
-- the users of the experiment in the environment left out for seeing two variants (AC-6.6).
--   conversion, mean: n, sum_y, sum_y2, sum_x, sum_x2, sum_xy (ratio columns null);
--   ratio: n, sum_num, sum_num2, sum_den, sum_den2, sum_num_den (the others null).
-- Sums are exact (DECIMAL and BIGINT) and only then cast to DOUBLE (002/AC-3.5).
with grid as (
  select
    w.experiment_id,
    w.experiment_key,
    w.environment_id,
    w.data_through,
    v.variant_key,
    v.weight_bps,
    v.is_control,
    m.metric_id,
    m.metric_key,
    m.metric_type
  from {{ ref('int_experiment_windows') }} as w
  join {{ ref('stg_experiment_variants') }} as v on v.experiment_id = w.experiment_id
  join {{ ref('stg_metrics') }} as m on m.experiment_id = w.experiment_id
),

sums as (
  select
    experiment_id,
    environment_id,
    variant_key,
    metric_id,
    count(*) as n,
    sum(y) as sum_y,
    sum(y * y) as sum_y2,
    sum(x) as sum_x,
    sum(x * x) as sum_x2,
    sum(x * y) as sum_xy,
    sum(num) as sum_num,
    sum(num * num) as sum_num2,
    sum(den) as sum_den,
    sum(den * den) as sum_den2,
    sum(num * den) as sum_num_den
  from {{ ref('experiment_user_metrics') }}
  group by experiment_id, environment_id, variant_key, metric_id
),

excluded as (
  select experiment_id, environment_id, count_if(is_excluded) as excluded
  from {{ ref('experiment_assignments') }}
  group by experiment_id, environment_id
)

{% set mean_like = "g.metric_type in ('conversion', 'mean')" %}
{% set ratio = "g.metric_type = 'ratio'" %}
select
  g.experiment_id,
  g.experiment_key,
  g.environment_id,
  g.variant_key,
  g.weight_bps,
  g.is_control,
  g.metric_id,
  g.metric_key,
  g.metric_type,
  coalesce(s.n, 0) as n,
  {%- for col in ['sum_y', 'sum_y2', 'sum_x', 'sum_x2', 'sum_xy'] %}
  case when {{ mean_like }} then cast(coalesce(s.{{ col }}, 0) as double) end as {{ col }},
  {%- endfor %}
  {%- for col in ['sum_num', 'sum_num2', 'sum_den', 'sum_den2', 'sum_num_den'] %}
  case when {{ ratio }} then cast(coalesce(s.{{ col }}, 0) as double) end as {{ col }},
  {%- endfor %}
  coalesce(e.excluded, 0) as excluded,
  g.data_through
from grid as g
left join sums as s
  on s.experiment_id = g.experiment_id
  and s.environment_id = g.environment_id
  and s.variant_key = g.variant_key
  and s.metric_id = g.metric_id
left join excluded as e
  on e.experiment_id = g.experiment_id and e.environment_id = g.environment_id
