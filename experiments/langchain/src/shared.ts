/**
 * [Experimento LangChain · ADR-012] Pequenos helpers comuns ao adaptador (A) e ao pipeline LCEL (B).
 * Nada daqui entra em `src/` do kit: o experimento importa o kit, nunca o contrário.
 */
import type { AIMessage } from '@langchain/core/messages';
import { ProviderError } from '../../../src/core/errors';
import type { Usage } from '../../../src/core/types';

/** Texto de uma resposta do LangChain: `content` pode ser string ou uma lista de partes. */
export function contentText(message: Pick<AIMessage, 'content'>): string {
  const { content } = message;
  if (typeof content === 'string') return content;
  return content
    .map((part) =>
      typeof part === 'object' && part !== null && 'text' in part ? String(part.text) : '',
    )
    .join('');
}

export function usageOf(message: Pick<AIMessage, 'usage_metadata'> | undefined): Usage {
  return {
    inputTokens: message?.usage_metadata?.input_tokens ?? 0,
    outputTokens: message?.usage_metadata?.output_tokens ?? 0,
  };
}

/**
 * Erro do LangChain/SDK vira `ProviderError` (regra 11) SEM `cause` e sem a mensagem original: o erro do SDK pode
 * carregar cabeçalhos ou a chave (CR-04). Só o status HTTP numérico entra, para diagnóstico.
 */
export function toProviderError(error: unknown, providerId: string): ProviderError {
  if (error instanceof ProviderError) return error;
  const status = (error as { status?: unknown } | null)?.status;
  const suffix = typeof status === 'number' ? ` (HTTP ${status})` : '';
  return new ProviderError(`Falha ao chamar o provider ${providerId}${suffix}.`, providerId);
}
