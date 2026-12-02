-- Valid, deduplicated events of the silver (exposures included, for the watermark).
select
  cast(event_id as varchar) as event_id,
  cast(event_type as varchar) as event_type,
  cast(name as varchar) as name,
  cast(user_id as varchar) as user_id,
  cast(event_ts as timestamp(6) with time zone) as event_ts,
  {% if var('golden', false) -%}
  cast(json_parse(numeric_properties) as map(varchar, double)) as numeric_properties,
  {%- else -%}
  numeric_properties,
  {%- endif %}
  cast(received_at as timestamp(6) with time zone) as received_at,
  cast(environment_id as varchar) as environment_id
from {{ lever_input('events') }}
