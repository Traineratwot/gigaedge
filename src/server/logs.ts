import { appendFile, mkdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { LogEntry, LogLevel } from "../shared/types";

const maxEntries = 2_000;
const maxFileBytes = 5 * 1024 * 1024;

export class LogStore {
  private readonly logsDir: string;
  private readonly file: string;
  private entries: LogEntry[] = [];
  private listeners = new Set<(entry: LogEntry) => void>();
  private sequence = 0;
  private queue: Promise<void> = Promise.resolve();
  private secrets = new Set<string>();

  constructor(dataDir: string) {
    this.logsDir = join(dataDir, "logs");
    this.file = join(this.logsDir, "assistant.log");
  }

  async init(): Promise<void> {
    await mkdir(this.logsDir, { recursive: true, mode: 0o700 });
    try {
      const lines = (await readFile(this.file, "utf8")).split("\n").filter(Boolean).slice(-maxEntries);
      for (const line of lines) {
        const match = line.match(/^(\S+) \[(info|warn|error)] \[([^\]]+)] (.*)$/);
        if (!match) continue;
        this.entries.push({
          id: ++this.sequence,
          timestamp: match[1] ?? new Date(0).toISOString(),
          level: (match[2] ?? "info") as LogLevel,
          source: match[3] ?? "unknown",
          message: match[4] ?? "",
        });
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }

  addSecret(secret: string): void {
    if (secret) this.secrets.add(secret);
  }

  add(level: LogLevel, source: string, message: string): LogEntry {
    const entry: LogEntry = {
      id: ++this.sequence,
      timestamp: new Date().toISOString(),
      level,
      source,
      message: this.redact(message),
    };
    this.entries.push(entry);
    if (this.entries.length > maxEntries) this.entries.splice(0, this.entries.length - maxEntries);
    for (const listener of this.listeners) listener(entry);
    this.queue = this.queue.then(() => this.persist(entry)).catch((error: unknown) => {
      console.error("Failed to persist log", error);
    });
    return entry;
  }

  list(limit = 500): LogEntry[] {
    return this.entries.slice(-Math.max(1, Math.min(limit, maxEntries)));
  }

  subscribe(listener: (entry: LogEntry) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  async download(): Promise<string> {
    await this.queue;
    try {
      return await readFile(this.file, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return "";
      throw error;
    }
  }

  async clear(): Promise<void> {
    this.entries = [];
    await this.queue;
    await writeFile(this.file, "", "utf8");
    this.add("info", "server", "Журнал очищен");
  }

  private redact(message: string): string {
    let safe = message;
    for (const secret of this.secrets) {
      safe = safe.split(secret).join("[скрыто]");
      safe = safe.split(encodeURIComponent(secret)).join("[скрыто]");
    }
    return safe;
  }

  private async persist(entry: LogEntry): Promise<void> {
    await this.rotateIfNeeded();
    const line = `${entry.timestamp} [${entry.level}] [${entry.source}] ${entry.message}\n`;
    await appendFile(this.file, line, "utf8");
  }

  private async rotateIfNeeded(): Promise<void> {
    try {
      if ((await stat(this.file)).size < maxFileBytes) return;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
      throw error;
    }
    for (let index = 2; index >= 0; index--) {
      const source = index === 0 ? this.file : `${this.file}.${index}`;
      const target = `${this.file}.${index + 1}`;
      try {
        await rename(source, target);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
    }
  }
}
