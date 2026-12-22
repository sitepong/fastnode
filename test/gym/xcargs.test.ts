import { describe, it, expect } from "vitest";
import { splitXcargs } from "../../src/gym/xcargs.js";

describe("splitXcargs", () => {
  it("keeps quoted values together", () => {
    expect(splitXcargs('OTHER_SWIFT_FLAGS="$(inherited) -DX" -quiet')).toEqual([
      "OTHER_SWIFT_FLAGS=$(inherited) -DX",
      "-quiet",
    ]);
    expect(splitXcargs("A='b c'  D=e")).toEqual(["A=b c", "D=e"]);
  });

  it("handles escapes and leaves variables unexpanded", () => {
    expect(splitXcargs("A=b\\ c B=\"say \\\"hi\\\"\" C=${HOME} D=$X")).toEqual([
      "A=b c",
      'B=say "hi"',
      "C=${HOME}",
      "D=$X",
    ]);
    expect(splitXcargs("'it''s'")).toEqual(["its"]);
    expect(splitXcargs('E=""')).toEqual(["E="]);
  });

  it("accepts arrays and empty input", () => {
    expect(splitXcargs(["A=b c", "", "-quiet"])).toEqual(["A=b c", "-quiet"]);
    expect(splitXcargs(undefined)).toEqual([]);
    expect(splitXcargs("   ")).toEqual([]);
  });

  it("rejects unterminated quotes", () => {
    expect(() => splitXcargs('A="b')).toThrow(/Unterminated/);
  });
});
