import type { LogEntry, LogLevel } from '../shared/types'

export interface Logger {
  info(message: string): void
  success(message: string): void
  warn(message: string): void
  error(message: string): void
}

type Sink = (entry: LogEntry) => void

/** Logger that fans entries out to sinks and keeps a bounded history. */
export class MemoryLogger implements Logger {
  private readonly sinks = new Set<Sink>()
  private readonly history: LogEntry[] = []

  constructor(private readonly maxEntries = 1000) {}

  subscribe(sink: Sink): () => void {
    this.sinks.add(sink)
    return () => this.sinks.delete(sink)
  }

  entries(): LogEntry[] {
    return [...this.history]
  }

  private emit(level: LogLevel, message: string): void {
    const entry: LogEntry = { level, message, time: new Date().toISOString() }
    this.history.push(entry)
    if (this.history.length > this.maxEntries) this.history.shift()
    for (const sink of this.sinks) sink(entry)
  }

  info(message: string): void {
    this.emit('info', message)
  }
  success(message: string): void {
    this.emit('success', message)
  }
  warn(message: string): void {
    this.emit('warn', message)
  }
  error(message: string): void {
    this.emit('error', message)
  }
}

export const silentLogger: Logger = {
  info: () => {},
  success: () => {},
  warn: () => {},
  error: () => {},
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
