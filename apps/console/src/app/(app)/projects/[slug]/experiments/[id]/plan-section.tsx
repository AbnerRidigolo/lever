import { ActionForm, SubmitButton } from '@/components/action-form';
import { LockNotice } from '@/components/lock-notice';
import { Card, Field, Input, Select } from '@/components/ui';
import type { ExperimentSetup } from '@/server/experiment-metrics';

import { calculateSampleSizeAction, setExperimentPlanAction } from './actions';
import { SampleSizeCalculator } from './sample-size-calculator';

export function PlanSection({
  slug,
  experimentId,
  setup,
  variants,
  canEdit,
}: {
  slug: string;
  experimentId: string;
  setup: ExperimentSetup;
  variants: number;
  canEdit: boolean;
}) {
  const { plan } = setup;
  // Viewers and completed experiments keep the calculation, but cannot save its result.
  const calculator = (
    <div className="mt-4 border-t pt-4">
      <SampleSizeCalculator
        slug={slug}
        experimentId={experimentId}
        calculate={calculateSampleSizeAction.bind(null, slug, experimentId)}
        alpha={plan.alpha}
        power={plan.power}
        variants={variants}
        canUse={canEdit && !setup.locked}
      />
    </div>
  );

  if (!canEdit) {
    return (
      <Card title="Plano">
        {setup.locked ? <LockNotice /> : null}
        <dl className="flex flex-col gap-1 text-sm">
          <div>Tamanho de amostra por variante: {plan.plannedSampleSize ?? 'não definido'}</div>
          <div>
            Efeito mínimo detectável:{' '}
            {plan.mde === null
              ? 'não definido'
              : `${plan.mde.value} (${plan.mde.kind === 'relative' ? 'relativo' : 'absoluto'})`}
          </div>
          <div>Nível de significância (α): {plan.alpha}</div>
          <div>Poder: {plan.power}</div>
        </dl>
        {calculator}
      </Card>
    );
  }

  return (
    <Card title="Plano">
      <ActionForm action={setExperimentPlanAction.bind(null, slug, experimentId)}>
        {setup.locked ? <LockNotice /> : null}
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Tamanho de amostra por variante">
            <Input
              name="plannedSampleSize"
              type="number"
              min={1}
              step={1}
              disabled={setup.locked}
              defaultValue={plan.plannedSampleSize ?? ''}
            />
          </Field>
          <Field label="Efeito mínimo detectável (MDE)">
            <Input
              name="mde"
              inputMode="decimal"
              disabled={setup.locked}
              defaultValue={plan.mde?.value ?? ''}
            />
          </Field>
          <Field label="Tipo do MDE">
            <Select
              name="mdeKind"
              defaultValue={plan.mde?.kind ?? 'relative'}
              disabled={setup.locked}
            >
              <option value="relative">Relativo</option>
              <option value="absolute">Absoluto</option>
            </Select>
          </Field>
          <Field label="Nível de significância (α, 0,001 a 0,2)">
            <Input
              name="alpha"
              inputMode="decimal"
              required
              disabled={setup.locked}
              defaultValue={plan.alpha}
            />
          </Field>
          <Field label="Poder (0,5 a 0,99)">
            <Input
              name="power"
              inputMode="decimal"
              required
              disabled={setup.locked}
              defaultValue={plan.power}
            />
          </Field>
        </div>
        <div>
          <SubmitButton disabled={setup.locked}>Salvar plano</SubmitButton>
        </div>
      </ActionForm>
      {calculator}
    </Card>
  );
}
