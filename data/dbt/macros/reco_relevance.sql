{#
  AUTHOR: relevance label of the ranker (spec 003, section 8.1; plan-features D7).
  Receives the raw signals of one displayed item of ranker_training_set (SQL expressions) and
  returns the LambdaRank label as an INTEGER expression. Reserved for the author: until it is
  written the label is null, and the `relevance` not-null test only runs with
  `features_author_ready`.
#}
{% macro reco_relevance(clicked, purchased_within_24h, position) -%}
  cast(null as integer)
{%- endmacro %}
