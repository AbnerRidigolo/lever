'use client';

import { METRIC_DIRECTIONS, METRIC_TYPES, type MetricType } from '@lever/schemas';
import { useState } from 'react';

import { Field, Input, Select } from './ui';

export const METRIC_TYPE_LABELS: Record<MetricType, string> = {
  conversion: 'Conversão',
  mean: 'Média',
  ratio: 'Razão',
};

export const METRIC_DIRECTION_LABELS = {
  increase: 'Aumentar',
  decrease: 'Diminuir',
} as const;

export interface MetricFieldsValue {
  key: string;
  name: string;
  type: MetricType;
  eventName: string;
  direction: 'increase' | 'decrease';
  valueProperty: string | null;
  denominatorEventName: string | null;
}

/** Fields of a metric; `valueProperty` shows only for `mean` and the denominator for `ratio`. */
export function MetricFields({ initial }: { initial?: MetricFieldsValue }) {
  const [type, setType] = useState<MetricType>(initial?.type ?? 'conversion');

  return (
    <>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Chave">
          <Input
            name="key"
            required
            maxLength={64}
            placeholder="checkout-conversion"
            defaultValue={initial?.key}
          />
        </Field>
        <Field label="Nome">
          <Input name="name" required maxLength={120} defaultValue={initial?.name} />
        </Field>
        <Field label="Tipo">
          <Select
            name="type"
            value={type}
            onChange={(event) => {
              setType(event.target.value as MetricType);
            }}
          >
            {METRIC_TYPES.map((value) => (
              <option key={value} value={value}>
                {METRIC_TYPE_LABELS[value]}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Direção desejada">
          <Select name="direction" defaultValue={initial?.direction ?? 'increase'}>
            {METRIC_DIRECTIONS.map((value) => (
              <option key={value} value={value}>
                {METRIC_DIRECTION_LABELS[value]}
              </option>
            ))}
          </Select>
        </Field>
        <Field label={type === 'ratio' ? 'Evento do numerador' : 'Evento'}>
          <Input
            name="eventName"
            required
            placeholder="order_completed"
            defaultValue={initial?.eventName}
          />
        </Field>
        {type === 'mean' ? (
          <Field label="Propriedade do valor">
            <Input
              name="valueProperty"
              required
              maxLength={64}
              placeholder="total"
              defaultValue={initial?.valueProperty ?? ''}
            />
          </Field>
        ) : null}
        {type === 'ratio' ? (
          <Field label="Evento do denominador">
            <Input
              name="denominatorEventName"
              required
              placeholder="session_started"
              defaultValue={initial?.denominatorEventName ?? ''}
            />
          </Field>
        ) : null}
      </div>
    </>
  );
}
