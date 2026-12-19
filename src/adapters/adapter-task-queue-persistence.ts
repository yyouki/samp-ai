import {
  closeSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync
} from "node:fs";
import { randomUUID } from "node:crypto";
import { basename, dirname, join, resolve } from "node:path";

const MAX_PERSISTED_BYTES = 32 * 1024 * 1024;

/**
 * Synchronous persistence contract used by AdapterTaskQueue.
 *
 * Implementations must replace the full snapshot atomically. The queue calls
 * save before acknowledging mutations to its caller.
 */
export interface AdapterTaskQueuePersistence {
  load(): unknown;
  save(snapshot: unknown): void;
}

/**
 * Single-process, file-backed task persistence.
 *
 * The file is written to a mode-0600 temporary file, fsynced, then atomically
 * renamed into place. Do not share one file between multiple core processes;
 * use a transactional database implementation for multi-instance deployments.
 */
export class FileAdapterTaskQueuePersistence implements AdapterTaskQueuePersistence {
  readonly filePath: string;

  constructor(filePath: string) {
    if (typeof filePath !== "string" || filePath.trim().length === 0) {
      throw new Error("Task persistence file path must be a non-empty string.");
    }
    this.filePath = resolve(filePath);
  }

  load(): unknown {
    let metadata;
    try {
      metadata = lstatSync(this.filePath);
    } catch (error) {
      if (isNodeError(error) && error.code === "ENOENT") {
        return undefined;
      }
      throw error;
    }

    if (metadata.isSymbolicLink() || !metadata.isFile()) {
      throw new Error("Task persistence path must point to a regular, non-symlink file.");
    }
    if (metadata.size > MAX_PERSISTED_BYTES) {
      throw new Error("Task persistence file exceeds the 32 MiB safety limit.");
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(readFileSync(this.filePath, "utf8")) as unknown;
    } catch (error) {
      throw new Error("Task persistence file contains invalid JSON.", { cause: error });
    }
    return parsed;
  }

  save(snapshot: unknown): void {
    const serialized = JSON.stringify(snapshot);
    if (typeof serialized !== "string") {
      throw new Error("Task persistence snapshot must be JSON-serializable.");
    }

    const byteLength = Buffer.byteLength(serialized, "utf8");
    if (byteLength > MAX_PERSISTED_BYTES) {
      throw new Error("Task persistence snapshot exceeds the 32 MiB safety limit.");
    }

    const directory = dirname(this.filePath);
    mkdirSync(directory, { recursive: true, mode: 0o700 });

    const temporaryPath = join(
      directory,
      "." + basename(this.filePath) + "." + process.pid + "." + randomUUID() + ".tmp"
    );

    let descriptor: number | undefined;
    try {
      // Exclusive creation prevents collisions and restricts the file to its owner.
      descriptor = openSync(temporaryPath, "wx", 0o600);
      writeFileSync(descriptor, serialized, { encoding: "utf8" });
      fsyncSync(descriptor);
      closeSync(descriptor);
      descriptor = undefined;

      // Same-directory rename keeps replacement atomic on supported local filesystems.
      renameSync(temporaryPath, this.filePath);

      // Persist the directory entry where the platform supports directory fsync.
      try {
        const directoryDescriptor = openSync(directory, "r");
        try {
          fsyncSync(directoryDescriptor);
        } finally {
          closeSync(directoryDescriptor);
        }
      } catch {
        // Some filesystems do not allow opening directories for fsync.
        // The snapshot file itself has already been fsynced and atomically renamed.
      }
    } catch (error) {
      if (descriptor !== undefined) {
        try {
          closeSync(descriptor);
        } catch {
          // Preserve the original persistence error.
        }
      }
      try {
        unlinkSync(temporaryPath);
      } catch (cleanupError) {
        if (!isNodeError(cleanupError) || cleanupError.code !== "ENOENT") {
          // A failed cleanup must not hide the original persistence failure.
        }
      }
      throw error;
    }
  }
}

function isNodeError(error: unknown): error is NodeJS.ErrnoException {
  return error instanceof Error && "code" in error;
}
