import type { CustomFunction, PrismaClient } from "@infera/database";
import { ErrorCode, InferaError, type Cache } from "@infera/shared";
import type { PlatformService } from "./platform-service";

/**
 * Custom code for servers the operator approved. The code runs inside QuickJS
 * compiled to WebAssembly: a separate JS engine with no access to INFERA's
 * process, network, database, files, environment or tokens. Each run gets a
 * fresh context, a 16 MB memory cap and a 100 ms time limit. The code only
 * receives a small `input` object and returns what INFERA should post.
 */

export const MAX_FUNCTIONS = 25;
export const MAX_CODE = 10_000;
const TIME_LIMIT_MS = 100;
const MEMORY_LIMIT = 16 * 1024 * 1024;

export interface FunctionInput {
  user: { id: string; name: string; bot: boolean };
  server: { id: string; name: string; memberCount: number };
  channel: { id: string; name: string };
  content: string;
  args: string[];
  now: number;
}

export interface FunctionOutput {
  reply?: string;
  embed?: { title?: string; description?: string; color?: number; footer?: string };
  react?: string;
}

export interface RunResult {
  ok: boolean;
  output: FunctionOutput | null;
  error: string | null;
  logs: string[];
  ms: number;
}

type QuickJS = Awaited<ReturnType<typeof import("quickjs-emscripten")["getQuickJS"]>>;
let quickjs: Promise<QuickJS> | null = null;
const engine = () => (quickjs ??= import("quickjs-emscripten").then((mod) => mod.getQuickJS()));

function sanitize(raw: unknown): FunctionOutput | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === "string" || typeof raw === "number" || typeof raw === "boolean") return { reply: String(raw).slice(0, 2000) };
  if (typeof raw !== "object") return null;
  const value = raw as Record<string, unknown>;
  const out: FunctionOutput = {};
  if (value.reply !== undefined && value.reply !== null) out.reply = String(value.reply).slice(0, 2000);
  if (value.embed && typeof value.embed === "object") {
    const e = value.embed as Record<string, unknown>;
    out.embed = {
      ...(e.title ? { title: String(e.title).slice(0, 256) } : {}),
      ...(e.description ? { description: String(e.description).slice(0, 4000) } : {}),
      ...(typeof e.color === "number" && Number.isFinite(e.color) ? { color: Math.max(0, Math.min(0xffffff, Math.round(e.color))) } : {}),
      ...(e.footer ? { footer: String(e.footer).slice(0, 2048) } : {}),
    };
    if (!out.embed.title && !out.embed.description) delete out.embed;
  }
  if (typeof value.react === "string" && [...value.react].length <= 2) out.react = value.react;
  return out.reply || out.embed || out.react ? out : null;
}

export class CustomFunctionService {
  constructor(
    private readonly db: PrismaClient,
    private readonly cache: Cache,
    private readonly platform: PlatformService,
  ) {}

  approved(guildId: string): Promise<boolean> {
    return this.platform.isBlacklisted("customcode", guildId);
  }

  private async assertApproved(guildId: string) {
    if (!(await this.approved(guildId))) throw new InferaError("Custom code isn't enabled for this server. The INFERA team enables it per server.", { code: ErrorCode.FORBIDDEN });
  }

  list(guildId: string): Promise<CustomFunction[]> {
    return this.db.customFunction.findMany({ where: { guildId }, orderBy: { createdAt: "asc" } });
  }

  /** Enabled functions for the message hot path, cached briefly. */
  async active(guildId: string): Promise<Array<Pick<CustomFunction, "id" | "name" | "trigger" | "match">>> {
    return this.cache.getOrSet(`infera:customfn:${guildId}`, 60, async () => {
      if (!(await this.approved(guildId))) return [];
      return this.db.customFunction.findMany({ where: { guildId, enabled: true }, select: { id: true, name: true, trigger: true, match: true } });
    });
  }

  private validate(input: { name?: unknown; trigger?: unknown; match?: unknown; code?: unknown }, partial: boolean) {
    const data: Record<string, unknown> = {};
    if (input.name !== undefined || !partial) {
      const name = typeof input.name === "string" ? input.name.trim().toLowerCase() : "";
      if (!/^[a-z0-9_-]{1,32}$/.test(name)) throw new InferaError("Name: 1–32 lowercase letters, numbers, - or _", { code: ErrorCode.VALIDATION_ERROR });
      data.name = name;
    }
    if (input.trigger !== undefined || !partial) data.trigger = input.trigger === "message" ? "message" : "command";
    if (input.match !== undefined || !partial) {
      const match = typeof input.match === "string" ? input.match.trim().toLowerCase().slice(0, 100) : "";
      if (!match) throw new InferaError("Set what triggers the function", { code: ErrorCode.VALIDATION_ERROR });
      data.match = match;
    }
    if (input.code !== undefined || !partial) {
      const code = typeof input.code === "string" ? input.code : "";
      if (!code.trim()) throw new InferaError("Write some code", { code: ErrorCode.VALIDATION_ERROR });
      if (code.length > MAX_CODE) throw new InferaError(`Code can be at most ${MAX_CODE} characters`, { code: ErrorCode.VALIDATION_ERROR });
      data.code = code;
    }
    return data;
  }

  async create(guildId: string, actorId: string, input: { name?: unknown; trigger?: unknown; match?: unknown; code?: unknown }) {
    await this.assertApproved(guildId);
    if ((await this.db.customFunction.count({ where: { guildId } })) >= MAX_FUNCTIONS) throw new InferaError(`Up to ${MAX_FUNCTIONS} functions per server`, { code: ErrorCode.VALIDATION_ERROR });
    const data = this.validate(input, false) as { name: string; trigger: string; match: string; code: string };
    try {
      const row = await this.db.customFunction.create({ data: { guildId, createdBy: actorId, ...data } });
      await this.cache.del(`infera:customfn:${guildId}`);
      return row;
    } catch {
      throw new InferaError("A function with that name already exists", { code: ErrorCode.VALIDATION_ERROR });
    }
  }

  async update(guildId: string, id: string, input: { name?: unknown; trigger?: unknown; match?: unknown; code?: unknown; enabled?: unknown }) {
    await this.assertApproved(guildId);
    const row = await this.db.customFunction.findFirst({ where: { id, guildId } });
    if (!row) throw new InferaError("Function not found", { code: ErrorCode.NOT_FOUND });
    const data = this.validate(input, true);
    if (typeof input.enabled === "boolean") data.enabled = input.enabled;
    const updated = await this.db.customFunction.update({ where: { id }, data });
    await this.cache.del(`infera:customfn:${guildId}`);
    return updated;
  }

  async remove(guildId: string, id: string) {
    const result = await this.db.customFunction.deleteMany({ where: { id, guildId } });
    await this.cache.del(`infera:customfn:${guildId}`);
    return result.count > 0;
  }

  get(guildId: string, id: string) {
    return this.db.customFunction.findFirst({ where: { id, guildId } });
  }

  /** Run code in a fresh sandbox. Never throws. */
  async run(code: string, input: FunctionInput): Promise<RunResult> {
    const started = Date.now();
    const logs: string[] = [];
    let QuickJS: QuickJS;
    try {
      QuickJS = await engine();
    } catch {
      return { ok: false, output: null, error: "The sandbox couldn't start.", logs, ms: 0 };
    }
    const { shouldInterruptAfterDeadline } = await import("quickjs-emscripten");
    const runtime = QuickJS.newRuntime();
    runtime.setMemoryLimit(MEMORY_LIMIT);
    runtime.setMaxStackSize(512 * 1024);
    runtime.setInterruptHandler(shouldInterruptAfterDeadline(Date.now() + TIME_LIMIT_MS));
    const vm = runtime.newContext();
    try {
      // console.log is the only host function: it only appends text to a list.
      const log = vm.newFunction("log", (...args) => {
        if (logs.length < 20) logs.push(args.map((arg) => String(vm.dump(arg))).join(" ").slice(0, 300));
      });
      const consoleObj = vm.newObject();
      vm.setProp(consoleObj, "log", log);
      vm.setProp(vm.global, "console", consoleObj);
      log.dispose();
      consoleObj.dispose();
      const source = `"use strict";\nconst input = Object.freeze(${JSON.stringify(input)});\n(function (input) {\n${code}\n})(input);`;
      const result = vm.evalCode(source, "function.js");
      if (result.error) {
        const err = vm.dump(result.error) as { name?: string; message?: string } | string;
        result.error.dispose();
        const message = typeof err === "string" ? err : err?.message === "interrupted" ? `Took longer than ${TIME_LIMIT_MS} ms and was stopped.` : `${err?.name ?? "Error"}: ${err?.message ?? "unknown"}`;
        return { ok: false, output: null, error: message.slice(0, 300), logs, ms: Date.now() - started };
      }
      const value = vm.dump(result.value);
      result.value.dispose();
      return { ok: true, output: sanitize(value), error: null, logs, ms: Date.now() - started };
    } catch (error) {
      const message = error instanceof Error && /memory/i.test(error.message) ? "Used more than 16 MB of memory and was stopped." : "The code crashed the sandbox.";
      return { ok: false, output: null, error: message, logs, ms: Date.now() - started };
    } finally {
      try {
        vm.dispose();
        runtime.dispose();
      } catch {
        // already torn down
      }
    }
  }

  async recordRun(id: string, error: string | null) {
    await this.db.customFunction.update({ where: { id }, data: { runs: { increment: 1 }, lastError: error } }).catch(() => undefined);
  }
}
