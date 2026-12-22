import { describe, it, expect } from "vitest";
import {
  DEVICE_FRAMES,
  detectDeviceFromDimensions,
  detectDeviceFromFilename,
} from "../../src/frameit/devices.js";

describe("DEVICE_FRAMES", () => {
  it("has at least 60 devices (Fastlane parity)", () => {
    expect(DEVICE_FRAMES.length).toBeGreaterThanOrEqual(60);
  });

  it("all devices have required fields", () => {
    for (const device of DEVICE_FRAMES) {
      expect(device.name).toBeTruthy();
      expect(device.width).toBeGreaterThan(0);
      expect(device.height).toBeGreaterThan(0);
      expect(device.screenWidth).toBeGreaterThan(0);
      expect(device.screenHeight).toBeGreaterThan(0);
      expect(["ios", "android", "mac", "any"]).toContain(device.platform);
    }
  });

  it("screen dimensions are smaller than or equal to frame dimensions", () => {
    for (const device of DEVICE_FRAMES) {
      expect(device.screenWidth).toBeLessThanOrEqual(device.width);
      expect(device.screenHeight).toBeLessThanOrEqual(device.height);
    }
  });

  it("includes both iOS and Android devices", () => {
    const platforms = new Set(DEVICE_FRAMES.map((d) => d.platform));
    expect(platforms.has("ios")).toBe(true);
    expect(platforms.has("android")).toBe(true);
  });

  it("has non-negative screen offsets", () => {
    for (const device of DEVICE_FRAMES) {
      expect(device.screenOffsetX).toBeGreaterThanOrEqual(0);
      expect(device.screenOffsetY).toBeGreaterThanOrEqual(0);
    }
  });
});

describe("detectDeviceFromDimensions", () => {
  it("detects iPhone 15 Pro Max (portrait)", () => {
    const device = detectDeviceFromDimensions(1290, 2796);
    expect(device).not.toBeNull();
    expect(device!.name).toContain("iPhone");
  });

  it("detects iPhone 15 Pro Max (landscape)", () => {
    const device = detectDeviceFromDimensions(2796, 1290);
    expect(device).not.toBeNull();
  });

  it("returns null for unknown dimensions", () => {
    expect(detectDeviceFromDimensions(100, 100)).toBeNull();
  });

  it("detects iPad Pro 12.9", () => {
    const device = detectDeviceFromDimensions(2048, 2732);
    expect(device).not.toBeNull();
    expect(device!.name).toContain("iPad");
  });

  it("detects Android device by resolution", () => {
    // 1080x2400 uniquely identifies Samsung Galaxy S21 (android)
    const device = detectDeviceFromDimensions(1080, 2400);
    expect(device).not.toBeNull();
    expect(device!.platform).toBe("android");
  });

  it("detects Samsung Galaxy S21", () => {
    const device = detectDeviceFromDimensions(1080, 2400);
    expect(device).not.toBeNull();
    expect(device!.name).toContain("Samsung");
  });

  it("detects iPad Pro 11-inch", () => {
    const device = detectDeviceFromDimensions(1668, 2388);
    expect(device).not.toBeNull();
    expect(device!.name).toContain("iPad Pro 11");
  });

  it("detects iPhone SE screen size", () => {
    // 750x1334 is the 4.7" iPhone screen — shared across iPhone 6s/7/8/SE 2/3
    const device = detectDeviceFromDimensions(750, 1334);
    expect(device).not.toBeNull();
    expect(device!.screenWidth).toBe(750);
    expect(device!.screenHeight).toBe(1334);
  });

  it("detects iPhone 8 Plus", () => {
    const device = detectDeviceFromDimensions(1242, 2208);
    expect(device).not.toBeNull();
    expect(device!.name).toContain("iPhone 8 Plus");
  });

  it("normalizes landscape to portrait for matching", () => {
    // iPad Pro 12.9: primary resolution 2048x2732
    const portrait = detectDeviceFromDimensions(2048, 2732);
    const landscape = detectDeviceFromDimensions(2732, 2048);
    expect(portrait).not.toBeNull();
    expect(landscape).not.toBeNull();
    expect(portrait!.name).toBe(landscape!.name);
  });

  it("returns first matching device for shared dimensions", () => {
    // 1170x2532 is shared by iPhone 13/13 Pro/12/12 Pro/14
    const device = detectDeviceFromDimensions(1170, 2532);
    expect(device).not.toBeNull();
  });
});

describe("detectDeviceFromFilename", () => {
  it("detects iPhone 15 Pro from filename", () => {
    const device = detectDeviceFromFilename("iPhone 15 Pro-screenshot.png");
    expect(device).not.toBeNull();
    expect(device!.name).toBe("iPhone 15 Pro");
  });

  it("detects Google Pixel 5", () => {
    const device = detectDeviceFromFilename("Google Pixel 5_home.png");
    expect(device).not.toBeNull();
    expect(device!.platform).toBe("android");
  });

  it("returns null for unrecognized filename", () => {
    expect(detectDeviceFromFilename("random-screenshot.png")).toBeNull();
  });

  it("is case-insensitive", () => {
    const device = detectDeviceFromFilename("iphone 15 pro-test.png");
    expect(device).not.toBeNull();
  });

  it("detects iPad Pro 12.9-inch from filename", () => {
    // Filenames following the slug id match Fastlane's `device.id` lookup.
    const device = detectDeviceFromFilename("ipadPro129_home_screen.png");
    expect(device).not.toBeNull();
    expect(device!.name).toContain("iPad Pro 12.9");
  });

  it("detects Samsung Galaxy S21 from filename", () => {
    const device = detectDeviceFromFilename("Samsung Galaxy S21-app.png");
    expect(device).not.toBeNull();
    expect(device!.name).toBe("Samsung Galaxy S21");
  });

  it("detects iPhone SE (3rd gen) from filename without parens", () => {
    // The regex uses unescaped parens from device name, so literal parens
    // in the filename create a capture group. Test the matching behavior:
    // "iphone se 3rd gen" matches the pattern since unescaped parens form a group.
    const device = detectDeviceFromFilename("iPhone SE 3rd gen portrait.png");
    expect(device).not.toBeNull();
    expect(device!.name).toContain("iPhone SE");
  });

  it("handles hyphenated names in filenames", () => {
    const device = detectDeviceFromFilename("iphone-15-pro-max_shot.png");
    expect(device).not.toBeNull();
    expect(device!.name).toBe("iPhone 15 Pro Max");
  });

  it("handles underscore-separated names", () => {
    const device = detectDeviceFromFilename("iphone_15_pro_home.png");
    expect(device).not.toBeNull();
  });

  it("returns first matching device for ambiguous filenames", () => {
    // "iPhone 15 Pro" matches before "iPhone 15 Pro Max" since it appears first
    // But "iPhone 15 Pro Max" has more chars so the regex matches it specifically
    const device = detectDeviceFromFilename("iPhone 15 Pro Max screenshot.png");
    expect(device).not.toBeNull();
    expect(device!.name).toBe("iPhone 15 Pro Max");
  });
});

describe("fastlane 2025-2026 device additions", () => {
  const byId = (id: string) => DEVICE_FRAMES.find((d) => d.id === id);

  it("adds iPhone 17 / 17 Pro / 17 Pro Max above the 16s", () => {
    const p16 = byId("iphone-16-pro")!.priority;
    for (const id of ["iphone-17", "iphone-17-pro", "iphone17-pro-max"]) {
      expect(byId(id)!.priority).toBeGreaterThan(p16);
    }
    expect(detectDeviceFromDimensions(1206, 2622)!.name).toBe("iPhone 17 Pro");
    expect(detectDeviceFromDimensions(1320, 2868)!.name).toBe("iPhone 17 Pro Max");
    expect(detectDeviceFromFilename("iPhone 17-01.png")!.name).toBe("iPhone 17");
    expect(detectDeviceFromFilename("iphone-17-pro_home.png")!.name).toBe("iPhone 17 Pro");
  });

  it("detects iPad Pro 13-inch (M5) at 2064x2752", () => {
    expect(detectDeviceFromDimensions(2064, 2752)!.id).toBe("ipad-pro-13-m5");
    expect(detectDeviceFromDimensions(2752, 2064)!.id).toBe("ipad-pro-13-m5");
  });

  it("detects iPhone Duo outer and inner screens", () => {
    expect(detectDeviceFromDimensions(1398, 2034)!.id).toBe("iphone-duo-outer");
    expect(detectDeviceFromDimensions(2853, 2007)!.id).toBe("iphone-duo-inner");
  });

  it("Surface Pro X is detected by filename only", () => {
    expect(detectDeviceFromDimensions(1920, 2880)).toBeNull();
    expect(detectDeviceFromFilename("surface-pro-x_1.png")!.id).toBe("surface-pro-x");
  });

  it("iPhone 12 Pro is Graphite", () => {
    expect(byId("iphone-12-pro")!.color).toBe("Graphite");
  });
});
