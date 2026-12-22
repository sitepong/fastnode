import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import type { SaveChangesOptions, StorageBackend, StorageParams } from "./index.js";

export class S3Storage implements StorageBackend {
  workingDirectory: string;
  private bucket: string;
  private region: string;
  private prefix: string;

  constructor(params: StorageParams) {
    this.bucket = params.s3Bucket ?? "";
    this.region = params.s3Region ?? "us-east-1";
    this.prefix = params.s3ObjectPrefix ?? "";
    this.workingDirectory = "";
  }

  async download(): Promise<string> {
    this.workingDirectory = mkdtempSync(join(tmpdir(), "fastnode-match-s3-"));
    const s3Path = this.prefix ? `s3://${this.bucket}/${this.prefix}` : `s3://${this.bucket}`;

    execFileSync("aws", ["s3", "sync", s3Path, this.workingDirectory, "--region", this.region], { stdio: "pipe" });

    return this.workingDirectory;
  }

  async saveChanges(files: string[], _message: string, options: SaveChangesOptions = {}): Promise<void> {
    const s3Path = this.prefix ? `s3://${this.bucket}/${this.prefix}` : `s3://${this.bucket}`;

    for (const file of options.filesToDelete ?? []) {
      const relativePath = file.replace(this.workingDirectory + "/", "");
      execFileSync("aws", ["s3", "rm", `${s3Path}/${relativePath}`, "--region", this.region], { stdio: "pipe" });
    }

    for (const file of files) {
      const relativePath = file.replace(this.workingDirectory + "/", "");
      execFileSync(
        "aws",
        ["s3", "cp", file, `${s3Path}/${relativePath}`, "--region", this.region],
        { stdio: "pipe" }
      );
    }
  }

  async cleanup(): Promise<void> {
    if (this.workingDirectory) {
      rmSync(this.workingDirectory, { recursive: true, force: true });
    }
  }
}
