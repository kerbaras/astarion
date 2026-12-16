import { model } from "./roll-display-model.mjs";

const fetch = globalThis.fetch;
globalThis.fetch = async (url, init) => {
  if (!String(url).startsWith("https://generativelanguage.googleapis.com/")) return fetch(url, init);
  const { contents, tools } = JSON.parse(init.body);
  const reply = await model.generate("", contents.map(({ parts }) => ({ text: parts[0].text })),
    tools?.flatMap(({ functionDeclarations }) => functionDeclarations) ?? []);
  const parts = reply.calls?.map(({ id, name, args }) => ({ functionCall: { id, name, args } })) ?? [{ text: reply.text }];
  return Response.json({ candidates: [{ content: { role: "model", parts } }] });
};
