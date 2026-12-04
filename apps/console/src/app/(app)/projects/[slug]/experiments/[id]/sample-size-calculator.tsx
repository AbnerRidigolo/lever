'use client';

import { useState, useActionState, startTransition } from 'react';

import { ActionForm, ActionMessage, SubmitButton } from '@/components/action-form';
import { Button, Field, Input, Select } from '@/components/ui';
import type { ActionState } from '@/lib/action-state';
import type { ExperimentSampleSize } from '@/server/sample-size';

import { setExperimentPlanAction } from './actions';

type CalculateAction = (
  state: ActionState<ExperimentSampleSize>,
  form: FormData,
) => Promise<ActionState<ExperimentSampleSize>>;

/** Sample-size calculator of the plan (002/AC-5.1 to AC-5.3). The numbers come from @lever/stats. */
export function SampleSizeCalculator({
  slug,
  experimentId,
  calculate,
  alpha,
  power,
  variants,
}: {
  slug: string;
  experimentId: string;
  calculate: CalculateAction;
  alpha: number;
  power: number;
  variants: number;
}) {
  const [metricType, setMetricType] = useState<'conversion' | 'mean'>('conversion');
  const [state, formAction] = useActionState(calculate, { status: 'idle' });

  return (
    <section aria-label="Calculadora de tamanho de amostra" className="flex flex-col gap-3">
      <h3 className="text-sm font-medium">Calculadora de tamanho de amostra</h3>
      <form
        className="flex flex-col gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          const data = new FormData(event.currentTarget);
          startTransition(() => {
            formAction(data);
          });
        }}
      >
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Tipo da métrica">
            <Select
              name="metricType"
              value={metricType}
              onChange={(event) => {
                setMetricType(event.target.value === 'mean' ? 'mean' : 'conversion');
              }}
            >
              <option value="conversion">Conversão</option>
              <option value="mean">Média</option>
            </Select>
          </Field>
          {metricType === 'conversion' ? (
            <Field label="Taxa de base (entre 0 e 1)">
              <Input name="baseRate" inputMode="decimal" required />
            </Field>
          ) : (
            <>
              <Field label="Média de base">
                <Input name="baseMean" inputMode="decimal" required />
              </Field>
              <Field label="Desvio padrão">
                <Input name="baseSd" inputMode="decimal" required />
              </Field>
            </>
          )}
          <Field label="Efeito mínimo detectável (MDE)">
            <Input name="mde" inputMode="decimal" required />
          </Field>
          <Field label="Tipo do MDE">
            <Select name="mdeKind" defaultValue="relative">
              <option value="relative">Relativo</option>
              <option value="absolute">Absoluto</option>
            </Select>
          </Field>
          <Field label="Nível de significância (α)">
            <Input name="alpha" inputMode="decimal" required defaultValue={alpha} />
          </Field>
          <Field label="Poder">
            <Input name="power" inputMode="decimal" required defaultValue={power} />
          </Field>
        </div>
        <p className="text-sm">Variantes do experimento: {variants}</p>
        <div>
          <Button type="submit">Calcular</Button>
        </div>
      </form>
      <ActionMessage state={state} />
      {state.status === 'success' && state.data !== undefined ? (
        <div className="flex flex-col gap-2">
          <p role="status" className="text-sm">
            Tamanho de amostra por variante: <strong>{state.data.perVariant}</strong>
          </p>
          <ActionForm action={setExperimentPlanAction.bind(null, slug, experimentId)}>
            <input type="hidden" name="plannedSampleSize" value={state.data.perVariant} />
            <input type="hidden" name="mde" value={state.data.mde.value} />
            <input type="hidden" name="mdeKind" value={state.data.mde.kind} />
            <input type="hidden" name="alpha" value={state.data.alpha} />
            <input type="hidden" name="power" value={state.data.power} />
            <div>
              <SubmitButton variant="secondary">Usar este tamanho</SubmitButton>
            </div>
          </ActionForm>
        </div>
      ) : null}
    </section>
  );
}
