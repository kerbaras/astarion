import type { Projection } from "@astarion/engine";
import type { ContextBundle, ContextTranscript, DmContextSystemFactory, TableKnowledge } from "./context-system.js";
import { createGameMasterContextSystem } from "./game-master.js";
import { longContext, publicHistory, publicHistoryFilter } from "./long-context.js";
import { createQdrantMemory } from "./qdrant-context.js";
import type { MemoryRole, QdrantOptions } from "./qdrant-context.js";
import { storyGraph } from "./story-graph.js";

export type GameMasterMemory = {
  context(role: MemoryRole, transcript: ContextTranscript | undefined, knowledge: TableKnowledge,
    query?: readonly (string | undefined)[], isPublicText?: (text: string) => boolean,
    story?: { state: Projection; sessionId: string }): Promise<ContextBundle>;
  close(): Promise<void>;
};

export type LongQdrantOptions = QdrantOptions & { contextWindowTokens?: number };

export function createLongQdrantGameMasterContextSystem(options: LongQdrantOptions): DmContextSystemFactory {
  const createMemory = createQdrantMemory(options);
  return (init) => {
    const memory = createMemory();
    const system = createGameMasterContextSystem(init, {
      async context(role, transcript, knowledge, query, isPublicText, story) {
        const visible = publicHistoryFilter(knowledge, isPublicText);
        const history = publicHistory(transcript, visible);
        const full = longContext(history, options.contextWindowTokens);
        const search = query?.filter((text): text is string => text !== undefined && visible(text)).join("\n");
        const relevant = await memory.retrieve(role, history, search);
        const canon = story ? await memory.story(role, storyGraph(story.state, story.sessionId, knowledge),
          search ?? history.slice(-4).map(({ text }) => text).join("\n"), role === "narrator" ? visible : undefined) : {};
        return {
          messages: [...full.messages ?? [], ...relevant.messages ?? [], ...canon.messages ?? []],
          systemAddendum: [full.systemAddendum, relevant.systemAddendum, canon.systemAddendum].filter(Boolean).join("\n\n"),
        };
      },
      close: memory.close,
    });
    return { ...system, id: "gm-long-qdrant" };
  };
}
