const DEFAULT_TEXT =
  'O experimento está em execução. Para mudar métricas, papéis ou plano, pause-o em todos os ambientes.';

export function LockNotice({ children = DEFAULT_TEXT }: { children?: string }) {
  return (
    <p role="note" className="rounded-md bg-amber-50 p-2 text-sm dark:bg-amber-950">
      {children}
    </p>
  );
}
