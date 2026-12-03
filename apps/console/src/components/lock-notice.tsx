export function LockNotice() {
  return (
    <p role="note" className="rounded-md bg-amber-50 p-2 text-sm dark:bg-amber-950">
      O experimento está em execução. Para mudar métricas, papéis ou plano, pause-o em todos os
      ambientes.
    </p>
  );
}
