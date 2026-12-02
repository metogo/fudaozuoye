import type { IncomingMessage, ServerResponse } from 'node:http';

export function notebookHandler(
  key?: string,
  timeoutMs?: number,
  config?: NodeJS.ProcessEnv,
  allowedOrigins?: Set<string>,
  quotaGate?: (request: IncomingMessage, body: Record<string, unknown>, signal: AbortSignal) => Promise<boolean> | boolean,
): (request: IncomingMessage, response: ServerResponse) => Promise<void>;
