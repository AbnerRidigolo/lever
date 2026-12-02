select
  cast(experiment_id as varchar) as experiment_id,
  cast(environment_id as varchar) as environment_id,
  cast(status as varchar) as status
from {{ lever_input('experiment_environments') }}
