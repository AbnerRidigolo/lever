select
  cast(experiment_id as varchar) as experiment_id,
  cast(key as varchar) as variant_key,
  cast(weight_bps as integer) as weight_bps,
  cast(is_control as boolean) as is_control
from {{ lever_input('experiment_variants') }}
