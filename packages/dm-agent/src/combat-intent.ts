const retreatPhrase = /^(?:retrocedo|me (?:alejo|retiro|aparto|pongo a distancia|(?:echo|voy|corro) para atras)|tomo distancia|doy un paso (?:hacia |para )?atras|(?:quiero|intento) (?:retroceder|alejarme|retirarme|dar un paso (?:hacia |para )?atras))(?: un poco)?(?: de (.+))?$/u;

function normalize(text: string) {
  return text.trim().toLowerCase().normalize("NFD").replace(/\p{M}/gu, "");
}

export function explicitRetreat(text: string, adversaries: readonly { name: string }[]) {
  const retreat = retreatPhrase.exec(normalize(text).replace(/^¡|[.!]+$/gu, ""));
  if (!retreat) return false;
  const from = retreat[1]?.replace(/^(?:el |la )/u, "");
  return !from || adversaries.some(({ name }) => {
    const adversary = normalize(name).replace(/^(?:el |la )/u, "");
    return adversary === from || adversary.startsWith(`${from} `);
  });
}
