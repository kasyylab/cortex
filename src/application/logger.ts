import { appendFileSync, mkdirSync, renameSync, statSync } from 'node:fs';
import path from 'node:path';
import type { Logger } from '../ports';

const SECRET_PATTERNS: RegExp[] = [/(sk-[A-Za-z0-9_-]{3})[A-Za-z0-9_-]{8,}/g, /(Bearer\s+)\S+/gi, /("?(?:api[_-]?key|authorization|apiKeyCipher)"?\s*[:=]\s*"?)[^",\s}]+/gi];

/** Removes API keys and bearer tokens from any log text. */
export function redact(text: string): string {
  return SECRET_PATTERNS.reduce((acc, re) => acc.replace(re, '$1[redacted]'), text);
}

function line(level: string, message: string, meta?: Record<string, unknown>): string {
  const metaText = meta && Object.keys(meta).length ? ` ${JSON.stringify(meta)}` : '';
  return redact(`${new Date().toISOString()} ${level.toUpperCase()} ${message}${metaText}`);
}

export const consoleLogger: Logger = {
  debug: () => undefined,
  info: () => undefined,
  warn: (m, meta) => console.warn(line('warn', m, meta)),
  error: (m, meta) => console.error(line('error', m, meta)),
};

export const silentLogger: Logger = { debug: () => undefined, info: () => undefined, warn: () => undefined, error: () => undefined };

/** Appends redacted lines to `<dir>/cortex.log`, rotating at 5 MB (one backup). */
export function createFileLogger(dir: string, mirror: Logger = consoleLogger): Logger {
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'cortex.log');
  const write = (level: string, message: string, meta?: Record<string, unknown>): void => {
    try {
      try {
        if (statSync(file).size > 5 * 1024 * 1024) renameSync(file, `${file}.1`);
      } catch {
        // no file yet
      }
      appendFileSync(file, `${line(level, message, meta)}\n`);
    } catch {
      // logging must never crash the app
    }
  };
  return {
    debug: (m, meta) => write('debug', m, meta),
    info: (m, meta) => write('info', m, meta),
    warn: (m, meta) => {
      write('warn', m, meta);
      mirror.warn(m, meta);
    },
    error: (m, meta) => {
      write('error', m, meta);
      mirror.error(m, meta);
    },
  };
}
