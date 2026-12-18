import { z } from "zod";
import type { RunStarted } from "./events.js";

export const checkOptionsSchema = z.strictObject({
  natural20Passes: z.boolean(),
  inspirationCap: z.int().min(0).max(2),
});
export type CheckOptions = z.infer<typeof checkOptionsSchema>;

export const DEFAULT_CHECK_OPTIONS: CheckOptions = { natural20Passes: true, inspirationCap: 1 };
/** Runs recorded before check options were pinned keep the natural 20 baseline and have no Inspiración. */
const UNPINNED_CHECK_OPTIONS: CheckOptions = { natural20Passes: true, inspirationCap: 0 };

export function pinnedCheckOptions(run: RunStarted["payload"], fallback = UNPINNED_CHECK_OPTIONS): CheckOptions {
  return "checkOptions" in run && run.checkOptions ? run.checkOptions : fallback;
}
