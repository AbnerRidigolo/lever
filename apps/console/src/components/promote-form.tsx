import type { EnvironmentKey } from '@lever/schemas';

import { promoteModelAction } from '@/app/actions/models';

import { ActionForm, SubmitButton } from './action-form';
import { Field, Input } from './ui';

/**
 * Explicit confirmation of a promotion (003/AC-3.7, plan D4): the editor types the version label,
 * which the Server Action checks again, so the confirmation holds on the server too.
 */
export function PromoteForm({
  slug,
  versionId,
  version,
  environment,
  current,
}: {
  slug: string;
  versionId: string;
  version: string;
  environment: EnvironmentKey;
  /** Label of the version now in `production` of the same kind and environment. */
  current: string | null;
}) {
  return (
    <ActionForm action={promoteModelAction.bind(null, slug, versionId, environment)}>
      <p className="text-sm">
        {current === null
          ? `Primeira versão deste tipo em production em ${environment}.`
          : `Arquiva ${current} em production em ${environment}.`}
      </p>
      <Field label={`Digite ${version} para confirmar`}>
        <Input name="confirm" autoComplete="off" required maxLength={64} />
      </Field>
      <div>
        <SubmitButton>Promover para production em {environment}</SubmitButton>
      </div>
    </ActionForm>
  );
}
