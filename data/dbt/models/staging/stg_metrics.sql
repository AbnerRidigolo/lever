-- Metrics attached to an experiment, with their definitions.
select
  cast(em.experiment_id as varchar) as experiment_id,
  cast(m.id as varchar) as metric_id,
  cast(m.key as varchar) as metric_key,
  cast(m.type as varchar) as metric_type,
  cast(m.event_name as varchar) as event_name,
  cast(m.value_property as varchar) as value_property,
  cast(m.denominator_event_name as varchar) as denominator_event_name
from {{ lever_input('experiment_metrics') }} as em
join {{ lever_input('metrics') }} as m on m.id = em.metric_id
