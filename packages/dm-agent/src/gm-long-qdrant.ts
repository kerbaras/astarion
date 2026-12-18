import type { ContextBundle, ContextTranscript, DmContextSystemFactory, TableKnowledge } from "./context-system.js";
import { createGameMasterContextSystem } from "./game-master.js";
import { longContext, publicHistory, publicHistoryFilter } from "./long-context.js";
import { createQdrantMemory } from "./qdrant-context.js";
import type { MemoryRole, QdrantOptions } from "./qdrant-context.js";

export type GameMasterMemory = {
  context(role: MemoryRole, transcript: ContextTranscript | undefined, knowledge: TableKnowledge,
    query?: readonly (string | undefined)[], isPublicText?: (text: string) => boolean): Promise<ContextBundle>;
  close(): Promise<void>;
};

export type LongQdrantOptions = QdrantOptions & { contextWindowTokens?: number };

export function createLongQdrantGameMasterContextSystem(options: LongQdrantOptions): DmContextSystemFactory {
  const createMemory = createQdrantMemory(options);
  return (init) => {
    const memory = createMemory();
    const system = createGameMasterContextSystem(init, {
      async context(role, transcript, knowledge, query, isPublicText) {
        const visible = publicHistoryFilter(knowledge, isPublicText);
        const history = publicHistory(transcript, visible);
        const full = longContext(history, options.contextWindowTokens);
        const search = query?.filter((text): text is string => text !== undefined && visible(text)).join("\n");
        const relevant = await memory.retrieve(role, history, search);
        return {
          messages: [...full.messages ?? [], ...relevant.messages ?? []],
          systemAddendum: [full.systemAddendum, relevant.systemAddendum].filter(Boolean).join("\n\n"),
        };
      },
      close: memory.close,
    });
    return { ...system, id: "gm-long-qdrant" };
  };
}
