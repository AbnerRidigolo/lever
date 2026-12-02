select
  cast(id as varchar) as experiment_id,
  cast(project_id as varchar) as project_id,
  cast(key as varchar) as experiment_key,
  cast(started_at as timestamp(6) with time zone) as started_at,
  cast(ended_at as timestamp(6) with time zone) as ended_at
from {{ lever_input('experiments') }}
