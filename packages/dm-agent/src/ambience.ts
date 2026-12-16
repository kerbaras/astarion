const RECENT_AMBIENCE = 6;

const functionWords = new Set([
  "algo", "alguien", "alguna", "alguno", "alrededor", "ante", "apenas", "aquel", "aquella", "aunque", "bajo", "cada",
  "como", "cuando", "desde", "donde", "ella", "ellas", "ellos", "entre", "esta", "estan", "estas", "este", "esto",
  "estos", "hace", "hacen", "hacia", "hasta", "llega", "llegan", "lugar", "mientras", "nada", "otra", "otras", "otro",
  "otros", "para", "parece", "pero", "porque", "puede", "queda", "quedan", "siente", "sienten", "sentis", "sigue",
  "siguen", "sobre", "solo", "tambien", "tiene", "tienen", "toda", "todas", "todavia", "todo", "todos", "tras",
  "vuelve",
]);

const sentences = (line: string) => line.split(/(?<=[.!?…])\s+/u).filter((sentence) => sentence.trim());

function images(sentence: string): Set<string> {
  const words = sentence.replace(/\[\[[^\]\n]*\]\]/gu, " ").toLowerCase().normalize("NFD").replace(/\p{M}/gu, "")
    .split(/[^a-zñ]+/u);
  return new Set(words.filter((word) => word.length >= 4 && !functionWords.has(word)).map((word) => word.slice(0, 5)));
}

/** Drops narrator sentences that reuse an image (smell, taste, texture, sound, element) from recent turns. */
export function freshAmbience(text: string, recent: readonly string[]) {
  const heard = new Set(recent.flatMap((sentence) => [...images(sentence)]));
  const kept: string[] = [];
  const repeated: string[] = [];
  const lines = text.split(/\n+/u).map((line) => sentences(line).filter((sentence) => {
    const stems = [...images(sentence)];
    const reused = stems.some((stem) => heard.has(stem));
    (reused ? repeated : kept).push(sentence.trim());
    if (!reused) for (const stem of stems) heard.add(stem);
    return !reused;
  }).join(" "));
  return { text: lines.filter(Boolean).join("\n"), kept, repeated };
}

/** `names` are the entity names the guard expanded from `[[id]]` references, which are not images. */
export function rememberAmbience(recent: readonly string[], told: string, names: readonly string[] = []): string[] {
  const unnamed = names.filter(Boolean).reduce((text, name) => text.replace(
    new RegExp(`(?<![\\p{L}\\p{N}])${name.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")}(?![\\p{L}\\p{N}])`, "gu"), " "), told);
  return [...recent, ...unnamed.split(/\n+/u).flatMap(sentences)].slice(-RECENT_AMBIENCE);
}
