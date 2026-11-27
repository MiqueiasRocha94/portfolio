"use client";

import type { ReactNode } from "react";

import { cn } from "@/lib/utils";

/** Texto curto do erro: a mensagem dele, ou o próprio valor quando não é `Error`. */
export function errorSummary(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Erro devolvido a um formulário (`FormDialog`, `NameDialog`): texto tratado, erro real, ou o texto com o erro. */
export type ShownError = string | Error | { message: string; error: unknown };

/** `ShownError` → props do `ErrorMessage`. */
export function shownErrorProps(shown: ShownError | null): { message?: string; error?: unknown } {
  if (shown == null) return {};
  if (typeof shown === "string") return { message: shown };
  if (shown instanceof Error) return { error: shown };
  return shown;
}

/**
 * Erro de uma operação com a tela montada (formulário, aviso rápido, bloco): o resumo e, no portal do app mobile ou
 * no modo desenvolvedor, "Mais detalhes" com o diagnóstico (chamada, causa do servidor, resposta, stack). Fora disso
 * (portfólio público, portal na web) só o resumo — docs/ferramentas-dev.md → "Ferramentas do dono no APK".
 * `message` troca o resumo (texto tratado); `error` é o erro real dos detalhes. Sem texto, não renderiza.
 */
export function ErrorMessage({
  message,
  error,
  className,
  as: Tag = "p",
  tone = "error",
}: {
  message?: ReactNode;
  error?: unknown;
  className?: string;
  /** `span` dentro de um bloco que já se anuncia (aviso rápido, linha de bloco): sem `role="alert"` próprio. */
  as?: "p" | "span";
  /** `inherit`: cor de quem envolve (aviso rápido, que já tem o ícone de erro). */
  tone?: "error" | "inherit";
}) {
  const text = message ?? (error == null ? null : errorSummary(error));
  let more: ReactNode = null;

  if (text == null || text === "" || text === false) return null;
  return (
    <Tag className={cn("text-sm", tone === "error" && "text-error", className)} role={Tag === "p" ? "alert" : undefined}>
      {text}
      {more ? <> {more}</> : null}
    </Tag>
  );
}
