{{ config(properties={'partitioning': "ARRAY['experiment_id']"}) }}
-- One row per experiment, environment and exposed user (section 8.1). Only exposures while
-- the experiment runs (from its start to the end of the window) and to a configured variant
-- count. A user exposed to more than one variant is kept, flagged and without a variant, so
-- the exclusions can be counted (002/AC-6.6).
with exposures as (
  select
    w.experiment_id,
    w.experiment_key,
    x.environment_id,
    x.user_id,
    x.variant_key,
    x.exposed_at
  from {{ ref('stg_exposures') }} as x
  join {{ ref('int_experiment_windows') }} as w
    on w.environment_id = x.environment_id and w.experiment_key = x.experiment_key
  join {{ ref('stg_experiment_variants') }} as v
    on v.experiment_id = w.experiment_id and v.variant_key = x.variant_key
  where x.exposed_at >= w.started_at and x.exposed_at <= w.window_end
)
select
  experiment_id,
  experiment_key,
  environment_id,
  user_id,
  case when count(distinct variant_key) = 1 then min(variant_key) end as variant_key,
  min(exposed_at) as first_exposure_at,
  count(distinct variant_key) as variant_count,
  count(distinct variant_key) > 1 as is_excluded
from exposures
group by experiment_id, experiment_key, environment_id, user_id
