/**
 * Streaming log template miner — Node.js Transform stream wrapper.
 *
 * Extends TemplateMiner with a `Transform` stream interface for processing
 * large log files, stdin, or HTTP response streams in real time.
 *
 * Features:
 * - Backpressure-aware: respects downstream consumer speed
 * - Line-delimited: splits input on newlines
 * - JSON output: each chunk is a JSON object with template + metadata
 * - Inherits all TemplateMiner capabilities (masking, persistence, profiling)
 *
 * Usage:
 * ```typescript
 * import { DrainStream } from "@agentix-e/drain-ts";
 * import { createReadStream } from "node:fs";
 *
 * createReadStream("app.log")
 *   .pipe(new DrainStream())
 *   .on("data", (result) => console.log(result.templateMined));
 * ```
 *
 * @module
 */

import { Transform, type TransformCallback } from "node:stream";
import { TemplateMiner } from "./TemplateMiner.js";
import type { TemplateMinerConfig } from "./TemplateMinerConfig.js";
import type { PersistenceHandler } from "./persistence/PersistenceHandler.js";
import type { AddLogResult } from "./core/types.js";
import { toError } from "./util/errors.js";

/**
 * Options for `DrainStream`.
 */
export interface DrainStreamOptions {
  /** TemplateMiner configuration (defaults used if omitted). */
  config?: TemplateMinerConfig;
  /** Optional persistence handler. */
  persistenceHandler?: PersistenceHandler | null;
  /** Whether to emit JSON objects (default) or strings. */
  objectMode?: boolean;
}

/**
 * A Node.js Transform stream that processes log lines through Drain
 * and outputs structured results.
 *
 * Each input chunk is treated as one or more log lines (split on `\n`).
 * Each output chunk is a JSON-serializable `AddLogResult` object
 * (in objectMode) or a JSON string.
 *
 * The stream handles backpressure naturally through Node.js stream
 * mechanics — it won't read more input until the consumer is ready.
 *
 * @example
 * ```typescript
 * // Pipe a log file through DrainStream
 * import { createReadStream, createWriteStream } from "node:fs";
 * import { DrainStream } from "@agentix-e/drain-ts";
 *
 * const stream = new DrainStream({
 *   config: TemplateMinerConfig.from({ simTh: 0.5 }),
 * });
 *
 * createReadStream("huge.log")
 *   .pipe(new SplitStream()) // optional: chunk into lines
 *   .pipe(stream)
 *   .pipe(createWriteStream("templates.jsonl"));
 * ```
 */
export class DrainStream extends Transform {
  private readonly _miner: TemplateMiner;
  private readonly _objectMode: boolean;
  private _buffer: string = "";
  private _lineCount: number = 0;

  /**
   * Creates a DrainStream.
   *
   * @param options - Configuration for the underlying TemplateMiner.
   */
  constructor(options: DrainStreamOptions = {}) {
    const objectMode = options.objectMode !== false;
    super({
      readableObjectMode: objectMode,
      writableObjectMode: false, // always accept Buffer/string input
    });

    this._objectMode = objectMode;

    const minerOpts: {
      config?: TemplateMinerConfig;
      persistenceHandler?: PersistenceHandler | null;
    } = {
      persistenceHandler: options.persistenceHandler ?? null,
    };
    if (options.config) minerOpts.config = options.config;
    this._miner = new TemplateMiner(minerOpts);
  }

  /**
   * Access the underlying TemplateMiner for direct API calls
   * (e.g., `match()`, `extractParameters()`).
   */
  get miner(): TemplateMiner {
    return this._miner;
  }

  /**
   * Total log lines processed so far.
   */
  get lineCount(): number {
    return this._lineCount;
  }

  /**
   * Current cluster count in the model.
   */
  get clusterCount(): number {
    return this._miner.drain.idToCluster.size;
  }

  // ============================================================
  // Transform implementation
  // ============================================================

  /**
   * Emits one result.
   *
   * In object mode the `AddLogResult` object is pushed as-is. In string mode
   * (readable side not in object mode) a newline-delimited JSON string is
   * pushed — pushing an object in that mode makes Node throw
   * `ERR_INVALID_ARG_TYPE`.
   */
  private _emitResult(result: AddLogResult): void {
    this.push(this._objectMode ? result : `${JSON.stringify(result)}\n`);
  }

  override _transform(
    chunk: Buffer | string,
    _encoding: BufferEncoding,
    callback: TransformCallback,
  ): void {
    try {
      const data = typeof chunk === "string" ? chunk : chunk.toString("utf-8");
      const buffer = this._buffer + data;

      // Only complete lines are processed; a trailing partial line stays in
      // the buffer until the next chunk (or `_flush`).
      const lastNewline = buffer.lastIndexOf("\n");
      if (lastNewline === -1) {
        // No line terminator in the buffer — nothing to emit yet
        this._buffer = buffer;
        callback();
        return;
      }

      this._buffer = buffer.slice(lastNewline + 1);

      for (const line of buffer.slice(0, lastNewline).split("\n")) {
        const trimmed = line.trim();
        if (!trimmed) continue; // skip empty lines

        const result = this._miner.addLogMessage(trimmed);
        this._lineCount++;
        this._emitResult(result);
      }

      callback();
    } catch (err) {
      callback(toError(err));
    }
  }

  override _flush(callback: TransformCallback): void {
    try {
      // Process any remaining partial line
      const trimmed = this._buffer.trim();
      if (trimmed) {
        const result = this._miner.addLogMessage(trimmed);
        this._lineCount++;
        this._emitResult(result);
      }
      callback();
    } catch (err) {
      callback(toError(err));
    }
  }
}

/**
 * Convenience: creates a DrainStream from a config and optional persistence.
 *
 * Equivalent to `new DrainStream({ config, persistenceHandler })`.
 */
export function createDrainStream(
  config?: TemplateMinerConfig,
  persistenceHandler?: PersistenceHandler | null,
): DrainStream {
  const opts: DrainStreamOptions = {};
  if (config) opts.config = config;
  if (persistenceHandler !== undefined)
    opts.persistenceHandler = persistenceHandler;
  return new DrainStream(opts);
}
