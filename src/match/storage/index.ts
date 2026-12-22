export interface SaveChangesOptions {
  /** Files removed from the working directory whose removal is saved too. */
  filesToDelete?: string[];
}

export interface StorageBackend {
  workingDirectory: string;
  download(): Promise<string>;
  /**
   * Save `files` (and `filesToDelete`) to the remote. Throws when that fails.
   * Leaves the working directory in place, so a run can save more later.
   */
  saveChanges(files: string[], message: string, options?: SaveChangesOptions): Promise<void>;
  cleanup(): Promise<void>;
}

export type StorageMode = "git" | "s3" | "local";

export interface StorageParams {
  mode: StorageMode;
  gitUrl?: string;
  gitBranch?: string;
  /** Path to an SSH private key file. */
  gitPrivateKey?: string;
  /**
   * Raw SSH private key content (alternative to `gitPrivateKey`). Written
   * to a temp file with `0600` perms before `git clone`.
   */
  gitPrivateKeyContent?: string;
  /** HTTP Basic auth credentials. */
  gitBasicAuth?: { user: string; pass: string };
  /** HTTP Bearer token for authorization. */
  gitBearerToken?: string;
  /** Override the commit author name. */
  gitUserName?: string;
  /** Override the commit author email. */
  gitUserEmail?: string;
  /** Disable the default `--depth 1` shallow clone. */
  shallowClone?: boolean;
  s3Bucket?: string;
  s3Region?: string;
  s3ObjectPrefix?: string;
  localPath?: string;
  teamId?: string;
}

export async function createStorage(params: StorageParams): Promise<StorageBackend> {
  switch (params.mode) {
    case "git": {
      const { GitStorage } = await import("./git.js");
      return new GitStorage(params);
    }
    case "s3": {
      const { S3Storage } = await import("./s3.js");
      return new S3Storage(params);
    }
    case "local": {
      const { LocalStorage } = await import("./local.js");
      return new LocalStorage(params);
    }
    default:
      throw new Error(`Unknown storage mode: ${params.mode}`);
  }
}
