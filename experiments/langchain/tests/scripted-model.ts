// Modelo de chat falso e roteirizado para os testes do experimento (sem rede): devolve as respostas em ordem e
// guarda o texto de cada chamada, para os testes conferirem o prompt (ex.: o feedback da nova tentativa).
import { BaseChatModel } from '@langchain/core/language_models/chat_models';
import { AIMessage, type BaseMessage } from '@langchain/core/messages';
import type { ChatResult } from '@langchain/core/outputs';

export class ScriptedChatModel extends BaseChatModel {
  readonly prompts: string[] = [];
  private index = 0;

  constructor(
    private readonly responses: Array<string | Error>,
    private readonly tokens = { input: 10, output: 5 },
  ) {
    super({});
  }

  _llmType(): string {
    return 'scripted';
  }

  async _generate(messages: BaseMessage[]): Promise<ChatResult> {
    this.prompts.push(messages.map((m) => String(m.content)).join('\n---\n'));
    const next = this.responses[Math.min(this.index++, this.responses.length - 1)];
    if (next instanceof Error) throw next;
    const text = next ?? '';
    return {
      generations: [
        {
          text,
          message: new AIMessage({
            content: text,
            usage_metadata: {
              input_tokens: this.tokens.input,
              output_tokens: this.tokens.output,
              total_tokens: this.tokens.input + this.tokens.output,
            },
          }),
        },
      ],
    };
  }

  get calls(): number {
    return this.prompts.length;
  }
}
