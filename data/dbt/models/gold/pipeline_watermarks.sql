-- Up to when the data of each environment is complete (002/AC-3.7): the latest receipt of a
-- valid event in the silver. Events are counted up to this instant (D7).
select
  environment_id,
  max(received_at) as data_through
from {{ ref('stg_events') }}
group by environment_id
