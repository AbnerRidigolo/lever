select
  cast(environment_id as varchar) as environment_id,
  cast(experiment_key as varchar) as experiment_key,
  cast(variant_key as varchar) as variant_key,
  cast(user_id as varchar) as user_id,
  cast(exposed_at as timestamp(6) with time zone) as exposed_at
from {{ lever_input('exposures') }}
