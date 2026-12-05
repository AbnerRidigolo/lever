import { setVariantModelsAction } from '@/app/actions/models';
import { ActionForm, SubmitButton } from '@/components/action-form';
import { LockNotice } from '@/components/lock-notice';
import { Card, Field, Select } from '@/components/ui';
import type { VariantModelsInput } from '@/lib/form';
import type { ModelVersionView } from '@/server/models';

const FROZEN =
  'O experimento está em execução. Para mudar os modelos das variantes, pause-o em todos os ambientes.';

/** Two-tower + ranker pair of each variant (003/AC-6.1), frozen while the experiment runs. */
export function VariantModelsSection({
  slug,
  experimentId,
  variants,
  current,
  versions,
  canEdit,
  locked,
}: {
  slug: string;
  experimentId: string;
  variants: readonly { key: string }[];
  current: VariantModelsInput['variants'];
  versions: ModelVersionView[];
  canEdit: boolean;
  locked: boolean;
}) {
  const of = new Map(current.map((row) => [row.variantKey, row]));
  const twoTowers = versions.filter((version) => version.kind === 'two_tower');
  const rankers = versions.filter((version) => version.kind === 'ranker');

  if (!canEdit || versions.length === 0) {
    return (
      <Card title="Modelos por variante">
        {locked && current.length > 0 ? <LockNotice>{FROZEN}</LockNotice> : null}
        {current.length === 0 ? (
          <p className="text-sm">Nenhum modelo associado.</p>
        ) : (
          <ul className="flex flex-col gap-1 text-sm">
            {current.map((row) => (
              <li key={row.variantKey}>
                {row.variantKey}: two-tower {row.twoTowerVersion}, ranqueador {row.rankerVersion}
              </li>
            ))}
          </ul>
        )}
      </Card>
    );
  }

  return (
    <Card title="Modelos por variante">
      <ActionForm action={setVariantModelsAction.bind(null, slug, experimentId)}>
        {locked ? <LockNotice>{FROZEN}</LockNotice> : null}
        <p className="text-sm">
          Deixe os dois campos vazios para não associar a variante. Com alguma variante associada,
          todas precisam estar para iniciar o experimento.
        </p>
        {variants.map((variant) => (
          <div key={variant.key} className="grid gap-2 sm:grid-cols-3">
            <span className="self-center text-sm font-medium">{variant.key}</span>
            <Field label={`Two-tower de ${variant.key}`}>
              <Select
                name={`twoTower:${variant.key}`}
                defaultValue={of.get(variant.key)?.twoTowerVersion ?? ''}
                disabled={locked}
              >
                <option value="">—</option>
                {twoTowers.map((version) => (
                  <option key={version.id} value={version.version}>
                    {version.version}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label={`Ranqueador de ${variant.key}`}>
              <Select
                name={`ranker:${variant.key}`}
                defaultValue={of.get(variant.key)?.rankerVersion ?? ''}
                disabled={locked}
              >
                <option value="">—</option>
                {rankers.map((version) => (
                  <option key={version.id} value={version.version}>
                    {version.version}
                  </option>
                ))}
              </Select>
            </Field>
          </div>
        ))}
        <div>
          <SubmitButton disabled={locked}>Salvar modelos</SubmitButton>
        </div>
      </ActionForm>
    </Card>
  );
}
