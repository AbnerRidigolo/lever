{# Fails with one row per value of `column_name` below `min`. #}
{% test min_value(model, column_name, min) %}
select {{ column_name }}
from {{ model }}
where {{ column_name }} < {{ min }}
{% endtest %}
