# Brain plans derived from Critical Role (CRD3)

`cases/` holds 6,704 Astarion Brain training cases, split by kit into files under 500 KB, rebuilt from table moments in
[CRD3](https://github.com/RevanthRameshkumar/CRD3) (`microsoft/crd3`), the Critical Role transcript corpus.

Each case keeps the moment's provenance in `source` (episode, transcript turns, category). The situation is rebuilt on a
public or synthetic Astarion d20 kit (`canon-demo` or one of the synthetic kits in `../kits/`), the
player lines are rewritten in Rioplatense Spanish, and `plan` is the `submit_turn_plan` call a Brain should make. Every
case is accepted by the planner validator on the first call, executed by the engine, and kept by a blind judge (every
score 4 or higher). Plans were written by Devin sessions, not by an OpenAI model or the current Brain.

Rebuild the training records (exact Brain prompt, tool schemas, target plan and engine outcome):

```sh
pnpm build && node sim/dist/src/plan-dataset.js export datasets/brain-plans/crd3/cases out/crd3
```

The 6,704 cases were validated and judged against the kits at commit `fa00240` (#283). Later kit edits change the Brain prompt,
so to rebuild the records with the prompt context they were judged on, export from that revision:

```sh
git worktree add ../astarion-crd3 fa00240 && cd ../astarion-crd3 && pnpm install && pnpm build \
  && node sim/dist/src/plan-dataset.js export datasets/brain-plans/crd3/cases out/crd3
```

## License

CRD3 is released under [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/); its transcripts come from the
[Critical Role Wiki](https://criticalrole.fandom.com/) community transcripts of Critical Role. These cases are an adaptation
of that material and are shared under the same license. Critical Role is not affiliated with this project.
