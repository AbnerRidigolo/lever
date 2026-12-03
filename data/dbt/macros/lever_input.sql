{#
  Relation of a gold input. Normal runs read the real sources: the silver in the `lake`
  catalog and the Lever database through the read-only `postgres` catalog of Trino.
  With the var `golden` the inputs are the seeds in seeds/golden (the golden test of
  002/FR-008). With `ac_3_6_broken_seed` too, experiment_variants comes from a seed with a
  duplicate key on purpose, whose test must stop `dbt build` (002/AC-3.6).
#}
{% macro lever_input(name) -%}
  {%- set sources = {
    'events': 'silver', 'exposures': 'silver',
    'experiments': 'lever_pg', 'experiment_environments': 'lever_pg',
    'experiment_variants': 'lever_pg', 'metrics': 'lever_pg', 'experiment_metrics': 'lever_pg'
  } -%}
  {%- if var('golden', false) -%}
    {%- if name == 'experiment_variants' and var('ac_3_6_broken_seed', false) -%}
      {{ ref('golden_experiment_variants_broken') }}
    {%- else -%}
      {{ ref('golden_' ~ name) }}
    {%- endif -%}
  {%- else -%}
    {{ source(sources[name], name) }}
  {%- endif -%}
{%- endmacro %}
