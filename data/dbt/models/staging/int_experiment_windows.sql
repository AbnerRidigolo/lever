-- Experiments analysed per environment (section 8.1): started, not draft in the environment,
-- and with data in it. The window ends at the end of the experiment or at data_through,
-- whichever comes first (D7).
select
  e.experiment_id,
  e.experiment_key,
  ee.environment_id,
  e.started_at,
  w.data_through,
  least(coalesce(e.ended_at, w.data_through), w.data_through) as window_end
from {{ ref('stg_experiment_environments') }} as ee
join {{ ref('stg_experiments') }} as e on e.experiment_id = ee.experiment_id
join {{ ref('pipeline_watermarks') }} as w on w.environment_id = ee.environment_id
where ee.status in ('running', 'paused', 'completed')
  and e.started_at is not null
