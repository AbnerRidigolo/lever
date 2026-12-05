{# Fails with one row per MAP(VARCHAR, DOUBLE) holding NaN or an infinite value (spec 003, 7.1). #}
{% test finite_map_values(model, column_name) %}
select {{ column_name }}
from {{ model }}
where any_match(map_values({{ column_name }}), x -> is_nan(x) or is_infinite(x))
{% endtest %}
