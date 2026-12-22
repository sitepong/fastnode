import { describe, it, expect, afterEach } from "vitest";
import { mkdtempSync, writeFileSync, statSync, rmSync, chmodSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { writeOwnerOnly, writeOwnerOnlySync, makeTempDir } from "../../src/cert/owner-only.js";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function scratch(): string {
  const d = mkdtempSync(join(tmpdir(), "fastnode-owner-only-test-"));
  dirs.push(d);
  return d;
}

const mode = (p: string) => statSync(p).mode & 0o777;

describe("owner-only writes", () => {
  it("writes a new file as 0600", async () => {
    const p = join(scratch(), "a.key");
    await writeOwnerOnly(p, "secret");
    expect(mode(p)).toBe(0o600);
  });

  it("narrows a file that already existed with wider permissions", async () => {
    const p = join(scratch(), "b.p12");
    writeFileSync(p, "old");
    chmodSync(p, 0o644);
    await writeOwnerOnly(p, "new");
    expect(mode(p)).toBe(0o600);

    const q = join(scratch(), "c.pem");
    writeFileSync(q, "old");
    chmodSync(q, 0o666);
    writeOwnerOnlySync(q, "new");
    expect(mode(q)).toBe(0o600);
  });

  it("makes a fresh private temp directory each time", async () => {
    const a = await makeTempDir("fastnode-owner-only-test-");
    const b = await makeTempDir("fastnode-owner-only-test-");
    dirs.push(a, b);
    expect(a).not.toBe(b);
    expect(mode(a)).toBe(0o700);
  });
});
