import { tokenCost, tokenRates } from "./pricing.js";
import type { RequestInterceptor, ServiceTier } from "./providers.js";

type ModelRole = "brain" | "narrator" | "player" | "judge" | "prose-gate" | "transcription";
type Usage = { input: number; cached: number; output: number };
type Call = { role: ModelRole; model: string; reservedUsd: number; estimatedUsd?: number; usage?: Usage };
export type SpendLedger = {
  exhausted(): boolean;
  reserve(usd: number, role: ModelRole, inFlight: boolean): boolean;
  settle(deltaUsd: number, role: ModelRole): void;
};
export type StopKind = "spend_cap" | "stall" | "exception" | "dead_end";

export class EvalStop extends Error {
  constructor(readonly kind: StopKind, message: string) {
    super(message);
  }
}

function tokens(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function readUsage(value: unknown): Usage | undefined {
  const usage = (value as { usage?: Record<string, unknown> } | null)?.usage;
  // llama.cpp's native /completion reports tokens beside the content, not in `usage`.
  const native = value as { tokens_evaluated?: unknown; tokens_predicted?: unknown; timings?: { cache_n?: unknown } } | null;
  const input = usage?.input_tokens ?? usage?.prompt_tokens ?? native?.tokens_evaluated;
  const output = usage?.output_tokens ?? usage?.completion_tokens ?? native?.tokens_predicted;
  const details = usage?.input_tokens_details ?? usage?.prompt_tokens_details;
  const cached = (details as { cached_tokens?: unknown } | undefined)?.cached_tokens ?? (usage ? undefined : native?.timings?.cache_n) ?? 0;
  if (tokens(input) && tokens(output) && tokens(cached) && cached <= input) return { input, output, cached };
}

export class EvalBudget {
  readonly #calls: Call[] = [];
  #committed = 0;
  #inFlight = 0;
  #stop?: EvalStop;
  signal?: AbortSignal;

  constructor(readonly capUsd: number, private readonly ledger?: SpendLedger) {
    if (!Number.isFinite(capUsd) || capUsd <= 0) throw new Error("Spend cap must be positive");
  }

  check() {
    if (this.#stop) throw this.#stop;
    if (this.ledger?.exhausted()) this.#halt("spend_cap", "The hosted game reached its model spend cap");
    if (this.signal?.aborted) this.#halt("stall", "Table deadline reached");
  }

  #halt(kind: StopKind, message: string): never {
    this.#stop ??= new EvalStop(kind, message);
    throw this.#stop;
  }

  intercept(role: ModelRole, model: string, serviceTier: ServiceTier = "default"): RequestInterceptor {
    const rates = tokenRates("OpenAI", model, serviceTier);
    if (!rates) throw new Error(`No ${serviceTier === "priority" ? "priority" : "standard"} rate for ${model}`);
    return async (body, send) => {
      this.check();
      const payload = JSON.parse(body);
      const maxOutput = payload.max_output_tokens ?? payload.max_completion_tokens;
      if (!tokens(maxOutput) || maxOutput === 0 || payload.model !== model || (payload.service_tier ?? "default") !== serviceTier) {
        this.#halt("exception", "Unexpected OpenAI request configuration");
      }
      // Reserve uncached UTF-8 bytes plus framing headroom, and all allowed output (including reasoning).
      const maxInput = Buffer.byteLength(body) + 8192;
      const call = this.#reserve(role, model, tokenCost(rates, maxInput, maxOutput).total);
      let response;
      this.#inFlight++;
      try {
        response = await send(this.signal);
      } catch (error) {
        if (this.ledger) throw error;
        const message = error instanceof Error ? error.message : "";
        const status = /^OpenAI(?: Responses)?: HTTP (\d{3})$/u.exec(message)?.[1];
        if (this.signal?.aborted || (error instanceof Error && error.name === "TimeoutError")) {
          this.#halt("stall", `${role} (${model}) timed out`);
        }
        this.#halt("exception", `${role} (${model}) request failed${status ? ` (HTTP ${status})` : ""}`);
      } finally {
        this.#inFlight--;
      }
      const usage = readUsage(response);
      if (!usage) {
        const message = `Missing usage from ${role} (${model}); reservation retained`;
        if (this.ledger) throw new EvalStop("exception", message);
        this.#halt("exception", message);
      }
      call.usage = usage;
      this.#settle(call, tokenCost(rates, usage.input, usage.output, usage.cached).total);
      if (usage.input > maxInput || usage.output > maxOutput) {
        this.#halt("exception", `${role} (${model}) usage exceeded the request estimate bound`);
      }
      return response;
    };
  }

  /** Meters a request to a self-hosted model: it costs nothing, but obeys the cap and table deadline and records token usage. */
  local(role: ModelRole, model: string): RequestInterceptor {
    return async (body, send) => {
      this.check();
      if (JSON.parse(body).model !== model) this.#halt("exception", "Unexpected local model request configuration");
      const call = this.#reserve(role, model, 0);
      let response;
      this.#inFlight++;
      try {
        response = await send(this.signal);
      } catch (error) {
        if (this.signal?.aborted || (error instanceof Error && error.name === "TimeoutError")) {
          this.#halt("stall", `${role} (${model}) timed out`);
        }
        const status = error instanceof Error ? /: HTTP (\d{3})$/u.exec(error.message)?.[1] : undefined;
        this.#halt("exception", `${role} (${model}) request failed${status ? ` (HTTP ${status})` : ""}`);
      } finally {
        this.#inFlight--;
      }
      call.usage = readUsage(response);
      this.#settle(call, 0);
      return response;
    };
  }

  /** Meters a call outside the Responses API: reserves `reservedUsd` under the cap, then settles to what `send` says it cost. */
  async meter<T>(role: ModelRole, model: string, reservedUsd: number, send: () => Promise<{ value: T; usd: number }>) {
    this.check();
    // A refused clip leaves the table open: only the director's own requests exhaust a host cap.
    const call = this.#reserve(role, model, reservedUsd, false);
    this.#inFlight++;
    try {
      const { value, usd } = await send();
      this.#settle(call, usd);
      return value;
    } finally {
      this.#inFlight--;
    }
  }

  #reserve(role: ModelRole, model: string, reservedUsd: number, exhausts = true) {
    if (this.ledger ? !this.ledger.reserve(reservedUsd, role, this.#inFlight > 0 || !exhausts) : this.#committed + reservedUsd >= this.capUsd) {
      const message = `Stopped before ${role} (${model}); next reservation $ ${reservedUsd.toFixed(6)} would reach the cap`;
      if (this.ledger) throw new EvalStop("spend_cap", message);
      this.#halt("spend_cap", message);
    }
    const call: Call = { role, model, reservedUsd };
    this.#calls.push(call);
    this.#committed += reservedUsd;
    return call;
  }

  #settle(call: Call, usd: number) {
    call.estimatedUsd = usd;
    this.ledger?.settle(usd - call.reservedUsd, call.role);
    this.#committed += usd - call.reservedUsd;
  }

  report() {
    const estimatedUsd = this.#calls.reduce((sum, call) => sum + (call.estimatedUsd ?? 0), 0);
    const unconfirmedUsd = this.#calls.reduce((sum, call) => sum + (call.estimatedUsd === undefined ? call.reservedUsd : 0), 0);
    return { capUsd: this.capUsd, estimatedUsd, unconfirmedUsd, calls: this.#calls.slice() };
  }
}
