export type Tool = { name: string; description: string; parameters: object };
export type ToolCall = { id: string; name: string; args: unknown };
export type Reply = {
  text?: string;
  calls?: ToolCall[];
  providerData?: unknown;
  usage?: { inputTokens: number; outputTokens: number; cachedTokens?: number };
};
export type Message =
  | { role: "user"; text: string }
  | { role: "assistant"; reply: Reply }
  | { role: "tool"; call: ToolCall; result: object };

export interface DmModel {
  generate(system: string, messages: readonly Message[], tools: readonly Tool[]): Promise<Reply>;
}
