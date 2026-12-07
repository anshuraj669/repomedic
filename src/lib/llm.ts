import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import type { BetaRunnableTool } from "@anthropic-ai/sdk/lib/tools/BetaRunnableTool";
import { eq, sql as dsql } from "drizzle-orm";
import type { z } from "zod";
import { db, schema } from "@/lib/db";
import { env } from "@/lib/env";

export const MODEL = "claude-opus-5-5";

// $ per million tokens for claude-opus-5-5.
const PRICE = { input: 4, output: 20, cacheWrite: 5, cacheRead: 0.2 };

/**
 * Server-side refusal fallback: if the model declines for policy reasons the API
 * re-runs the request on a fallback model inside the same call.
 */
const FALLBACK = {
  betas: ["server-side-fallback-2026-07-01"] as Anthropic.AnthropicBeta[],
  fallbacks: "default" as const,
};

let client: Anthropic | undefined;
function anthropic(): Anthropic {
  if (!client) client = new Anthropic({ maxRetries: 4, timeout: 10 * 60_000 });
  return client;
}

export class BudgetExceededError extends Error {}
export class ModelRefusalError extends Error {}

export type Effort = "low" | "medium" | "high" | "xhigh";

/** Tracks spend for one run and refuses new calls past the budget. */
export class LlmSession {
  spentUsd = 0;
  constructor(
    public readonly runId: string,
    public readonly budgetUsd = env().RUN_BUDGET_USD,
  ) {}

  async record(usage: Anthropic.Beta.BetaUsage) {
    const input = usage.input_tokens ?? 0;
    const output = usage.output_tokens ?? 0;
    const cacheWrite = usage.cache_creation_input_tokens ?? 0;
    const cacheRead = usage.cache_read_input_tokens ?? 0;
    const cost =
      (input * PRICE.input + output * PRICE.output + cacheWrite * PRICE.cacheWrite + cacheRead * PRICE.cacheRead) /
      1_000_000;
    this.spentUsd += cost;
    await db
      .update(schema.runs)
      .set({
        inputTokens: dsql`${schema.runs.inputTokens} + ${input + cacheWrite + cacheRead}`,
        outputTokens: dsql`${schema.runs.outputTokens} + ${output}`,
        costUsd: dsql`${schema.runs.costUsd} + ${cost}`,
      })
      .where(eq(schema.runs.id, this.runId));
  }

  protected guard() {
    if (this.spentUsd >= this.budgetUsd) {
      throw new BudgetExceededError(
        `run budget of $${this.budgetUsd.toFixed(2)} reached ($${this.spentUsd.toFixed(2)} spent)`,
      );
    }
  }

  /** One call that must return JSON matching `schema`. */
  async structured<T extends z.ZodType>(args: {
    system: string;
    prompt: string;
    schema: T;
    effort?: Effort;
    maxTokens?: number;
  }): Promise<z.infer<T>> {
    this.guard();
    const stream = anthropic().beta.messages.stream({
      model: MODEL,
      max_tokens: args.maxTokens ?? 32_000,
      ...FALLBACK,
      output_config: { effort: args.effort ?? "medium", format: betaZodOutputFormat(args.schema) },
      system: [{ type: "text", text: args.system, cache_control: { type: "ephemeral" } }],
      messages: [{ role: "user", content: args.prompt }],
    });
    const msg = await stream.finalMessage();
    await this.record(msg.usage);
    assertUsable(msg);
    const text = msg.content.find((b): b is Anthropic.Beta.BetaTextBlock => b.type === "text")?.text;
    if (!text) throw new Error("model returned no text block");
    const parsed = args.schema.safeParse(JSON.parse(text));
    if (!parsed.success) throw new Error(`model output failed schema validation: ${parsed.error.message}`);
    return parsed.data;
  }

  /**
   * Agentic tool loop (SDK tool runner). Tools are confined to a workspace by
   * their own implementations. Returns the final assistant text.
   */
  async agentWithContent(args: {
    system: string;
    content: Anthropic.Beta.BetaContentBlockParam[];
    tools: BetaRunnableTool<any>[]; // eslint-disable-line @typescript-eslint/no-explicit-any
    effort?: Effort;
    maxIterations?: number;
    onTurn?: (msg: Anthropic.Beta.BetaMessage) => Promise<void> | void;
  }): Promise<string> {
    this.guard();
    const runner = anthropic().beta.messages.toolRunner({
      model: MODEL,
      max_tokens: 32_000,
      ...FALLBACK,
      max_iterations: args.maxIterations ?? 40,
      output_config: { effort: args.effort ?? "high" },
      system: [{ type: "text", text: args.system, cache_control: { type: "ephemeral" } }],
      tools: args.tools,
      messages: [{ role: "user", content: args.content }],
    });
    let last: Anthropic.Beta.BetaMessage | undefined;
    for await (const msg of runner) {
      last = msg;
      await this.record(msg.usage);
      await args.onTurn?.(msg);
      if (msg.stop_reason === "refusal") break;
      if (this.spentUsd >= this.budgetUsd) {
        throw new BudgetExceededError(`run budget of $${this.budgetUsd.toFixed(2)} reached mid-task`);
      }
    }
    if (!last) throw new Error("agent produced no response");
    assertUsable(last);
    return last.content
      .filter((b): b is Anthropic.Beta.BetaTextBlock => b.type === "text")
      .map((b) => b.text)
      .join("\n")
      .trim();
  }
}

function assertUsable(msg: Anthropic.Beta.BetaMessage) {
  if (msg.stop_reason === "refusal") {
    throw new ModelRefusalError(
      `model declined this step${msg.stop_details?.category ? ` (${msg.stop_details.category})` : ""}`,
    );
  }
  if (msg.stop_reason === "max_tokens") throw new Error("model output was cut off at max_tokens");
}

/** Human-readable message for an API failure, without leaking request internals. */
export function describeLlmError(err: unknown): string {
  if (err instanceof BudgetExceededError || err instanceof ModelRefusalError) return err.message;
  if (err instanceof Anthropic.AuthenticationError) return "Anthropic API key is missing or invalid";
  if (err instanceof Anthropic.RateLimitError) return "Anthropic rate limit hit after retries; try again shortly";
  if (err instanceof Anthropic.BadRequestError) return `Anthropic rejected the request: ${err.message}`;
  if (err instanceof Anthropic.APIConnectionError) return "could not reach the Anthropic API";
  if (err instanceof Anthropic.APIError) return `Anthropic API error ${err.status}: ${err.message}`;
  if (err instanceof Anthropic.AnthropicError) return `Anthropic client error (check the worker's API key): ${err.message}`;
  return err instanceof Error ? err.message : String(err);
}
