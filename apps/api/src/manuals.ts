import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { shelfWith } from "@astarion/brain/manuals";
import type { ManualShelves, PrivateManual } from "@astarion/brain/manuals";
import type { RulesShelf } from "@astarion/brain/rules-index";

export type ManualSummary = Omit<PrivateManual, "sections"> & { sections: number };

const summary = ({ sections, ...manual }: PrivateManual): ManualSummary => ({ ...manual, sections: sections.length });

/**
 * The manuals accounts bring, kept on disk under one directory per account, named by a hash of its id. Only that
 * account's tables read them; nothing here goes to canon, the repository or the audit log.
 */
export class ManualLibrary implements ManualShelves {
  readonly #dir: string;
  readonly #owners = new Map<string, { manuals: ReadonlyMap<string, PrivateManual>; shelf: RulesShelf }>();

  constructor(dir: string) {
    if (!isAbsolute(dir)) throw new Error("ASTARION_MANUALS_DIR debe ser una ruta absoluta.");
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    this.#dir = dir;
  }

  #ownerDir(owner: string) {
    return join(this.#dir, createHash("sha256").update(owner).digest("hex").slice(0, 32));
  }

  #shelved(owner: string) {
    let shelved = this.#owners.get(owner);
    if (!shelved) {
      const dir = this.#ownerDir(owner);
      const files = existsSync(dir) ? readdirSync(dir).filter((name) => name.endsWith(".json")) : [];
      shelved = this.#shelve(owner, new Map(files.map((name) => {
        const manual = JSON.parse(readFileSync(join(dir, name), "utf8")) as PrivateManual;
        return [manual.id, manual];
      })));
    }
    return shelved;
  }

  #shelve(owner: string, manuals: ReadonlyMap<string, PrivateManual>) {
    const shelved = { manuals, shelf: shelfWith(owner, [...manuals.values()].sort((a, b) => a.id.localeCompare(b.id))) };
    this.#owners.set(owner, shelved);
    return shelved;
  }

  shelf(owner: string): RulesShelf {
    return (ruleset) => this.#shelved(owner).shelf(ruleset);
  }

  list(owner: string): ManualSummary[] {
    return [...this.#shelved(owner).manuals.values()].map(summary).sort((a, b) => a.id.localeCompare(b.id));
  }

  /** Stores a manual for an account, replacing one with the same id; its tables search it from their next request. */
  put(owner: string, manual: PrivateManual): ManualSummary {
    const dir = this.#ownerDir(owner);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const path = join(dir, `${manual.id}.json`);
    writeFileSync(`${path}.tmp`, JSON.stringify(manual), { mode: 0o600 });
    renameSync(`${path}.tmp`, path);
    this.#shelve(owner, new Map(this.#shelved(owner).manuals).set(manual.id, manual));
    return summary(manual);
  }

  remove(owner: string, id: string): boolean {
    const manuals = new Map(this.#shelved(owner).manuals);
    if (!manuals.delete(id)) return false;
    rmSync(join(this.#ownerDir(owner), `${id}.json`));
    this.#shelve(owner, manuals);
    return true;
  }
}
