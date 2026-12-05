{#
  Relation of a gold input. Normal runs read the real sources: the silver in the `lake`
  catalog and the Lever database through the read-only `postgres` catalog of Trino.
  With the var `golden` the inputs are the seeds in seeds/golden (the golden test of
  002/FR-008). With `ac_3_6_broken_seed` too, experiment_variants comes from a seed with a
  duplicate key on purpose, whose test must stop `dbt build` (002/AC-3.6).
  `reco_events` is the same silver table as `events`, with its own golden seed so the
  recommendation gold (spec 003) is tested apart from the experiment gold.
#}
{% macro lever_input(name) -%}
  {%- set sources = {
    'events': ['silver', 'events'], 'reco_events': ['silver', 'events'],
    'exposures': ['silver', 'exposures'], 'orders': ['silver', 'orders'],
    'experiments': ['lever_pg', 'experiments'],
    'experiment_environments': ['lever_pg', 'experiment_environments'],
    'experiment_variants': ['lever_pg', 'experiment_variants'],
    'metrics': ['lever_pg', 'metrics'], 'experiment_metrics': ['lever_pg', 'experiment_metrics'],
    'products': ['lever_pg', 'products'], 'environments': ['lever_pg', 'environments']
  } -%}
  {%- if var('golden', false) -%}
    {%- if name == 'experiment_variants' and var('ac_3_6_broken_seed', false) -%}
      {{ ref('golden_experiment_variants_broken') }}
    {%- else -%}
      {{ ref('golden_' ~ name) }}
    {%- endif -%}
  {%- else -%}
    {{ source(sources[name][0], sources[name][1]) }}
  {%- endif -%}
{%- endmacro %}
