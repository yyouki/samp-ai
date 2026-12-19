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
import { dirname, resolve } from "node:path";
import type {
  AuthenticatedAdapterIdentity,
  RegisteredAdapter
} from "./adapter-registry.js";

export interface AdapterRegistrySnapshot {
  readonly version: 1;
  readonly adapters: readonly RegisteredAdapter[];
}

export interface AdapterRegistryPersistence {
  load(): unknown;
  save(snapshot: AdapterRegistrySnapshot): void;
}

export interface PersistedBearerAdapterCredential {
  readonly digest: string;
  readonly identity: AuthenticatedAdapterIdentity;
}

export interface BearerAdapterCredentialSnapshot {
  readonly version: 1;
  readonly credentials: readonly PersistedBearerAdapterCredential[];
}

export interface BearerAdapterCredentialPersistence {
  load(): unknown;
  save(snapshot: BearerAdapterCredentialSnapshot): void;
}

class AtomicJsonFile {
  private readonly filePath: string;

  constructor(filePath: string, private readonly maxBytes: number) {
    if (!filePath.trim()) {
      throw new Error("An adapter state file path is required.");
    }

    this.filePath = resolve(filePath);
  }

  load(): unknown {
    let stat;

    try {
      stat = lstatSync(this.filePath);
    } catch (error) {
      if (
        typeof error === "object" &&
        error !== null &&
        "code" in error &&
        (error as NodeJS.ErrnoException).code === "ENOENT"
      ) {
        return undefined;
      }

      throw error;
    }

    if (stat.isSymbolicLink() || !stat.isFile()) {
      throw new Error("Adapter state path must be a regular file, not a symlink.");
    }

    if (stat.size > this.maxBytes) {
      throw new Error("Adapter state file exceeds the configured size limit.");
    }

    const contents = readFileSync(this.filePath, "utf8");
    if (Buffer.byteLength(contents, "utf8") > this.maxBytes) {
      throw new Error("Adapter state file exceeds the configured size limit.");
    }

    try {
      return JSON.parse(contents) as unknown;
    } catch (error) {
      throw new Error("Adapter state file contains invalid JSON.", {
        cause: error
      });
    }
  }

  save(snapshot: unknown): void {
    const serialized = JSON.stringify(snapshot);
    if (typeof serialized !== "string") {
      throw new Error("Adapter state snapshot could not be serialized.");
    }

    if (Buffer.byteLength(serialized, "utf8") > this.maxBytes) {
      throw new Error("Adapter state snapshot exceeds the configured size limit.");
    }

    const directory = dirname(this.filePath);
    mkdirSync(directory, { recursive: true, mode: 0o700 });

    const temporaryPath =
      this.filePath + "." + process.pid + "." + randomUUID() + ".tmp";
    let descriptor: number | undefined;

    try {
      // Exclusive creation and owner-only mode prevent temp-file reuse or broad access.
      descriptor = openSync(temporaryPath, "wx", 0o600);
      writeFileSync(descriptor, serialized, "utf8");
      fsyncSync(descriptor);
      closeSync(descriptor);
      descriptor = undefined;

      // Same-directory rename keeps replacement atomic on local filesystems.
      renameSync(temporaryPath, this.filePath);

      try {
        const directoryDescriptor = openSync(directory, "r");
        try {
          fsyncSync(directoryDescriptor);
        } finally {
          closeSync(directoryDescriptor);
        }
      } catch {
        // Some platforms/filesystems do not allow fsync on directory handles.
      }
    } catch (error) {
      if (descriptor !== undefined) {
        try {
          closeSync(descriptor);
        } catch {
          // Preserve the original write error.
        }
      }

      try {
        unlinkSync(temporaryPath);
      } catch {
        // The temporary file may already have been renamed or removed.
      }

      throw error;
    }
  }
}

/** Atomic local-file snapshot store for one core process. */
export class FileAdapterRegistryPersistence implements AdapterRegistryPersistence {
  private readonly file: AtomicJsonFile;

  constructor(filePath: string) {
    this.file = new AtomicJsonFile(filePath, 16 * 1024 * 1024);
  }

  load(): unknown {
    return this.file.load();
  }

  save(snapshot: AdapterRegistrySnapshot): void {
    this.file.save(snapshot);
  }
}

/** Stores bearer-token digests only; plaintext tokens are never persisted. */
export class FileBearerAdapterCredentialPersistence
  implements BearerAdapterCredentialPersistence
{
  private readonly file: AtomicJsonFile;

  constructor(filePath: string) {
    this.file = new AtomicJsonFile(filePath, 8 * 1024 * 1024);
  }

  load(): unknown {
    return this.file.load();
  }

  save(snapshot: BearerAdapterCredentialSnapshot): void {
    this.file.save(snapshot);
  }
}
