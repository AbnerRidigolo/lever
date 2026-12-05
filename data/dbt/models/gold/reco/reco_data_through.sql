-- Cut of the recommendation gold (spec 003, plan-features D1): the smallest, across the
-- environments, of the latest event day of each one (midnight UTC). One value per run, written
-- on every environment; features and training data only use events with event_ts < data_through.
with per_environment as (
  select
    environment_id,
    date_trunc('day', max(event_ts) at time zone 'UTC') as last_day
  from {{ ref('stg_reco_events') }}
  group by environment_id
)
select
  environment_id,
  cast(min(last_day) over () as timestamp(6) with time zone) as data_through
from per_environment
