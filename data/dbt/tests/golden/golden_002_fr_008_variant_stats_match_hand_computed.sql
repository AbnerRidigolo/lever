{{ config(enabled=var('golden', false)) }}
-- 002/FR-008, 002/AC-6.5, 002/AC-6.6, 002/AC-8.4: the sufficient statistics built from the
-- golden seeds equal the values computed by hand (seeds/golden/golden_expected_variant_stats.csv).
-- Returns the rows found on only one side; none means the test passes.
{% set cols = 'experiment_key, variant_key, metric_key, weight_bps, n, sum_y, sum_y2, sum_x, sum_x2, sum_xy, sum_num, sum_num2, sum_den, sum_den2, sum_num_den, excluded' %}
with actual as (
  select {{ cols }} from {{ ref('experiment_variant_stats') }}
),
expected as (
  select {{ cols }} from {{ ref('golden_expected_variant_stats') }}
)
(select 'missing' as side, * from (select * from expected except select * from actual))
union all
(select 'unexpected' as side, * from (select * from actual except select * from expected))
