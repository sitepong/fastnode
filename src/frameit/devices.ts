/**
 * Device frame definitions ported from Fastlane's `frameit/device_types.rb`.
 *
 * Each device mirrors Fastlane's `Device.new(id, name, priority, resolutions,
 * ppi, color, platform)` declaration. Frame canvas dimensions and screen
 * offsets are computed from the primary screen resolution, because Fastlane
 * resolves those at runtime from the downloaded `offsets.json` in its frames
 * repository — which is not bundled here.
 *
 * For modern edge-to-edge devices (post-2017 iPhones, Pixel 3+, recent Samsung),
 * the frame adds a small 4–7% horizontal bezel. For bezeled devices, padding
 * roughly follows the real chassis (~10% X, ~18% Y). These estimates mean
 * `frameScreenshots` still composites sensibly, but they are not pixel-perfect
 * reproductions of the real frame PNGs.
 *
 * Device names follow Fastlane's `formatted_name_without_apple`: the "Apple "
 * prefix is stripped, as are parenthesised suffixes (e.g. "(3rd generation)").
 */

export interface DeviceFrame {
  /** Fastlane device id (slug). Used for filename detection. */
  id: string;
  /** Human-readable device name (matches Fastlane's `formatted_name_without_apple`). */
  name: string;
  /** Priority (from Fastlane). Higher wins when multiple devices match. */
  priority: number;
  /** Frame canvas dimensions (computed). */
  width: number;
  height: number;
  /** Primary screen resolution used for detection and compositing. */
  screenWidth: number;
  screenHeight: number;
  /** All supported screen resolutions [width, height] for detection. */
  screenResolutions: Array<[number, number]>;
  /** Screen-within-frame offset in pixels. */
  screenOffsetX: number;
  screenOffsetY: number;
  /** "any" devices (e.g. Windows tablets) are only matched by filename, never by size. */
  platform: "ios" | "android" | "mac" | "any";
  /** Optional PPI from Fastlane. */
  ppi?: number;
  /** Default color from Fastlane. */
  color?: string;
}

interface ComputeInput {
  id: string;
  name: string;
  priority: number;
  resolutions: Array<[number, number]>;
  ppi?: number;
  color?: string;
  platform: "ios" | "android" | "mac" | "any";
  style: "edge" | "bezel" | "tablet" | "mac";
}

function buildFrame(d: ComputeInput): DeviceFrame {
  // Pick the portrait resolution (smaller = width)
  const [res] = d.resolutions;
  const [a, b] = res;
  const screenWidth = Math.min(a, b);
  const screenHeight = Math.max(a, b);

  let width: number;
  let height: number;
  let offsetX: number;
  let offsetY: number;

  switch (d.style) {
    case "edge": {
      // Modern edge-to-edge: ~4% X bezel each side, minimal Y bezel
      const padX = Math.round(screenWidth * 0.04);
      const padY = Math.round(screenHeight * 0.005);
      width = screenWidth + padX * 2;
      height = screenHeight + padY * 2;
      offsetX = padX;
      offsetY = padY;
      break;
    }
    case "bezel": {
      // Older bezeled phones: ~5% X, ~9% Y each side
      const padX = Math.round(screenWidth * 0.05);
      const padY = Math.round(screenHeight * 0.09);
      width = screenWidth + padX * 2;
      height = screenHeight + padY * 2;
      offsetX = padX;
      offsetY = padY;
      break;
    }
    case "tablet": {
      const padX = Math.round(screenWidth * 0.05);
      const padY = Math.round(screenHeight * 0.05);
      width = screenWidth + padX * 2;
      height = screenHeight + padY * 2;
      offsetX = padX;
      offsetY = padY;
      break;
    }
    case "mac": {
      const padX = Math.round(screenWidth * 0.08);
      const padY = Math.round(screenHeight * 0.12);
      width = screenWidth + padX * 2;
      height = screenHeight + padY * 2;
      offsetX = padX;
      offsetY = padY;
      break;
    }
  }

  return {
    id: d.id,
    name: d.name,
    priority: d.priority,
    width,
    height,
    screenWidth,
    screenHeight,
    screenResolutions: d.resolutions,
    screenOffsetX: offsetX,
    screenOffsetY: offsetY,
    platform: d.platform,
    ppi: d.ppi,
    color: d.color,
  };
}

/**
 * All devices from Fastlane's `frameit/device_types.rb` (66 entries) plus
 * iPhone 15/16 models that Apple released after Fastlane's last update, and
 * a couple of Samsung Galaxy S21 entries carried over from fastnode's
 * pre-port list. Ordered descending by priority so `detectDevice*` picks the
 * newest/highest priority device when multiple match.
 */
export const DEVICE_FRAMES: DeviceFrame[] = [
  // ── iPhone Duo (foldable: outer and inner screens) ──
  buildFrame({ id: "iphone-duo-outer", name: "iPhone Duo Outer", priority: 16, resolutions: [[1398, 2034], [2034, 1398]], ppi: 460, color: "Night Sky", platform: "ios", style: "edge" }),
  buildFrame({ id: "iphone-duo-inner", name: "iPhone Duo Inner", priority: 16, resolutions: [[2007, 2853], [2853, 2007]], ppi: 460, color: "Night Sky", platform: "ios", style: "edge" }),

  // ── iPhone 17 (above the 16s; the Pro wins 1206x2622 ties by coming first) ──
  buildFrame({ id: "iphone17-pro-max", name: "iPhone 17 Pro Max", priority: 15, resolutions: [[1320, 2868], [2868, 1320]], ppi: 460, color: "Silver", platform: "ios", style: "edge" }),
  buildFrame({ id: "iphone-17-pro", name: "iPhone 17 Pro", priority: 15, resolutions: [[1206, 2622], [2622, 1206]], ppi: 460, color: "Silver", platform: "ios", style: "edge" }),
  buildFrame({ id: "iphone-17", name: "iPhone 17", priority: 15, resolutions: [[1206, 2622], [2622, 1206]], ppi: 460, color: "Black", platform: "ios", style: "edge" }),

  // ── iPhones 15/16 (post-Fastlane) ──
  buildFrame({ id: "iphone16-pro-max", name: "iPhone 16 Pro Max", priority: 14, resolutions: [[1320, 2868], [2868, 1320]], ppi: 460, color: "Black Titanium", platform: "ios", style: "edge" }),
  buildFrame({ id: "iphone-16-pro", name: "iPhone 16 Pro", priority: 14, resolutions: [[1206, 2622], [2622, 1206]], ppi: 460, color: "Black Titanium", platform: "ios", style: "edge" }),
  buildFrame({ id: "iphone-16-plus", name: "iPhone 16 Plus", priority: 14, resolutions: [[1290, 2796], [2796, 1290]], ppi: 458, color: "Black", platform: "ios", style: "edge" }),
  buildFrame({ id: "iphone-16", name: "iPhone 16", priority: 14, resolutions: [[1179, 2556], [2556, 1179]], ppi: 460, color: "Black", platform: "ios", style: "edge" }),
  buildFrame({ id: "iphone15-pro-max", name: "iPhone 15 Pro Max", priority: 13, resolutions: [[1290, 2796], [2796, 1290]], ppi: 460, color: "Black Titanium", platform: "ios", style: "edge" }),
  buildFrame({ id: "iphone-15-pro", name: "iPhone 15 Pro", priority: 13, resolutions: [[1179, 2556], [2556, 1179]], ppi: 460, color: "Black Titanium", platform: "ios", style: "edge" }),
  buildFrame({ id: "iphone-15-plus", name: "iPhone 15 Plus", priority: 13, resolutions: [[1290, 2796], [2796, 1290]], ppi: 458, color: "Black", platform: "ios", style: "edge" }),
  buildFrame({ id: "iphone-15", name: "iPhone 15", priority: 13, resolutions: [[1179, 2556], [2556, 1179]], ppi: 460, color: "Black", platform: "ios", style: "edge" }),

  // ── iPhones (Fastlane Platform::IOS) ──
  buildFrame({ id: "iphone14-pro-max", name: "iPhone 14 Pro Max", priority: 12, resolutions: [[1290, 2796], [2796, 1290]], ppi: 458, color: "Black", platform: "ios", style: "edge" }),
  buildFrame({ id: "iphone-14-pro", name: "iPhone 14 Pro", priority: 12, resolutions: [[1179, 2556], [2556, 1179]], ppi: 460, color: "Black", platform: "ios", style: "edge" }),
  buildFrame({ id: "iphone-14-plus", name: "iPhone 14 Plus", priority: 12, resolutions: [[1284, 2778], [2778, 1284]], ppi: 458, color: "Midnight", platform: "ios", style: "edge" }),
  buildFrame({ id: "iphone-14", name: "iPhone 14", priority: 12, resolutions: [[1170, 2532], [2532, 1170]], ppi: 460, color: "Midnight", platform: "ios", style: "edge" }),
  buildFrame({ id: "iphone13-pro-max", name: "iPhone 13 Pro Max", priority: 11, resolutions: [[1284, 2778], [2778, 1284]], ppi: 458, color: "Graphite", platform: "ios", style: "edge" }),
  buildFrame({ id: "iphone-13-pro", name: "iPhone 13 Pro", priority: 11, resolutions: [[1170, 2532], [2532, 1170]], ppi: 460, color: "Graphite", platform: "ios", style: "edge" }),
  buildFrame({ id: "iphone-13", name: "iPhone 13", priority: 11, resolutions: [[1170, 2532], [2532, 1170]], ppi: 460, color: "Midnight", platform: "ios", style: "edge" }),
  buildFrame({ id: "iphone-13-mini", name: "iPhone 13 Mini", priority: 11, resolutions: [[1080, 2340], [2340, 1080]], ppi: 476, color: "Midnight", platform: "ios", style: "edge" }),
  buildFrame({ id: "iphone12-pro-max", name: "iPhone 12 Pro Max", priority: 10, resolutions: [[1284, 2778], [2778, 1284]], ppi: 458, color: "Graphite", platform: "ios", style: "edge" }),
  buildFrame({ id: "iphone-12-pro", name: "iPhone 12 Pro", priority: 10, resolutions: [[1170, 2532], [2532, 1170]], ppi: 460, color: "Graphite", platform: "ios", style: "edge" }),
  buildFrame({ id: "iphone-12", name: "iPhone 12", priority: 10, resolutions: [[1170, 2532], [2532, 1170]], ppi: 460, color: "Black", platform: "ios", style: "edge" }),
  buildFrame({ id: "iphone-12-mini", name: "iPhone 12 Mini", priority: 10, resolutions: [[1125, 2436], [2436, 1125]], ppi: 476, color: "Black", platform: "ios", style: "edge" }),
  buildFrame({ id: "iphone11-pro-max", name: "iPhone 11 Pro Max", priority: 9, resolutions: [[1242, 2688], [2688, 1242]], ppi: 458, color: "Space Gray", platform: "ios", style: "edge" }),
  buildFrame({ id: "iphone-11-pro", name: "iPhone 11 Pro", priority: 9, resolutions: [[1125, 2436], [2436, 1125]], ppi: 458, color: "Space Gray", platform: "ios", style: "edge" }),
  buildFrame({ id: "iphone-11", name: "iPhone 11", priority: 9, resolutions: [[828, 1792], [1792, 828]], ppi: 326, color: "Black", platform: "ios", style: "edge" }),
  buildFrame({ id: "iphone-XS-Max", name: "iPhone XS Max", priority: 8, resolutions: [[1242, 2688], [2688, 1242]], ppi: 458, color: "Space Gray", platform: "ios", style: "edge" }),
  buildFrame({ id: "iphone-XR", name: "iPhone XR", priority: 8, resolutions: [[828, 1792], [1792, 828]], ppi: 326, color: "Space Gray", platform: "ios", style: "edge" }),
  buildFrame({ id: "iphone-XS", name: "iPhone XS", priority: 8, resolutions: [[1125, 2436], [2436, 1125]], ppi: 458, color: "Space Gray", platform: "ios", style: "edge" }),
  buildFrame({ id: "iphone-X", name: "iPhone X", priority: 7, resolutions: [[1125, 2436], [2436, 1125]], ppi: 458, color: "Space Gray", platform: "ios", style: "edge" }),
  buildFrame({ id: "iphone-8", name: "iPhone 8", priority: 6, resolutions: [[750, 1334], [1334, 750]], ppi: 326, color: "Space Gray", platform: "ios", style: "bezel" }),
  buildFrame({ id: "iphone-8-plus", name: "iPhone 8 Plus", priority: 6, resolutions: [[1242, 2208], [2208, 1242]], ppi: 401, color: "Space Gray", platform: "ios", style: "bezel" }),
  buildFrame({ id: "iphone-7", name: "iPhone 7", priority: 5, resolutions: [[750, 1334], [1334, 750]], ppi: 326, color: "Matte Black", platform: "ios", style: "bezel" }),
  buildFrame({ id: "iphone-7-plus", name: "iPhone 7 Plus", priority: 5, resolutions: [[1242, 2208], [2208, 1242]], ppi: 401, color: "Matte Black", platform: "ios", style: "bezel" }),
  buildFrame({ id: "iphone-6s", name: "iPhone 6s", priority: 4, resolutions: [[750, 1334], [1334, 750]], ppi: 326, color: "Space Gray", platform: "ios", style: "bezel" }),
  buildFrame({ id: "iphone-6s-plus", name: "iPhone 6s Plus", priority: 4, resolutions: [[1242, 2208], [2208, 1242]], ppi: 401, color: "Space Gray", platform: "ios", style: "bezel" }),
  buildFrame({ id: "iphone-se", name: "iPhone SE", priority: 3, resolutions: [[640, 1096], [640, 1136], [1136, 600], [1136, 640]], ppi: 326, color: "Space Gray", platform: "ios", style: "bezel" }),
  buildFrame({ id: "iphone-5s", name: "iPhone 5s", priority: 2, resolutions: [[640, 1096], [640, 1136], [1136, 600], [1136, 640]], ppi: 326, color: "Space Gray", platform: "ios", style: "bezel" }),
  buildFrame({ id: "iphone-5c", name: "iPhone 5c", priority: 2, resolutions: [[640, 1136], [1136, 640]], ppi: 326, color: "White", platform: "ios", style: "bezel" }),

  // ── iPads ──
  buildFrame({ id: "ipad-pro-13-m5", name: "iPad Pro 13-inch M5", priority: 6, resolutions: [[2064, 2752], [2752, 2064]], ppi: 264, color: "Black", platform: "ios", style: "tablet" }),
  buildFrame({ id: "ipadPro11", name: "iPad Pro 11-inch", priority: 1, resolutions: [[1668, 2388], [2388, 1668]], ppi: 265, color: "Space Gray", platform: "ios", style: "tablet" }),
  buildFrame({ id: "ipadPro129", name: "iPad Pro 12.9-inch 4th generation", priority: 5, resolutions: [[2048, 2732], [2732, 2048]], ppi: 264, color: "Space Gray", platform: "ios", style: "tablet" }),
  buildFrame({ id: "ipadPro129-3gen", name: "iPad Pro 12.9-inch 3rd generation", priority: 4, resolutions: [[2048, 2732], [2732, 2048]], ppi: 264, color: "Space Gray", platform: "ios", style: "tablet" }),
  buildFrame({ id: "ipad-pro", name: "iPad Pro", priority: 3, resolutions: [[2048, 2732], [2732, 2048]], ppi: 264, color: "Space Gray", platform: "ios", style: "tablet" }),
  buildFrame({ id: "ipad105", name: "iPad Pro 10.5-inch", priority: 1, resolutions: [[1668, 2224], [2224, 1668]], ppi: 265, color: "Space Gray", platform: "ios", style: "tablet" }),
  buildFrame({ id: "ipad-10-2", name: "iPad 10.2", priority: 1, resolutions: [[1620, 2160], [2160, 1620]], ppi: 264, color: "Space Gray", platform: "ios", style: "tablet" }),
  buildFrame({ id: "ipad-air-2", name: "iPad Air 2", priority: 1, resolutions: [[1536, 2048], [2048, 1536]], ppi: 264, color: "Space Gray", platform: "ios", style: "tablet" }),
  buildFrame({ id: "ipad-air-2019", name: "iPad Air 2019", priority: 2, resolutions: [[1668, 2224], [2224, 1668]], ppi: 265, color: "Space Gray", platform: "ios", style: "tablet" }),
  buildFrame({ id: "ipad-mini-4", name: "iPad Mini 4", priority: 2, resolutions: [[1536, 2048], [2048, 1536]], ppi: 324, color: "Space Gray", platform: "ios", style: "tablet" }),
  buildFrame({ id: "ipad-mini-2019", name: "iPad Mini 2019", priority: 3, resolutions: [[1536, 2048], [2048, 1536]], ppi: 324, color: "Space Gray", platform: "ios", style: "tablet" }),

  // ── Mac ──
  buildFrame({ id: "mac", name: "MacBook", priority: 0, resolutions: [[1280, 800], [1440, 900], [2560, 1600], [2880, 1800]], color: "Space Gray", platform: "mac", style: "mac" }),

  // ── Google Pixel (Android) ──
  buildFrame({ id: "google-pixel-5", name: "Google Pixel 5", priority: 10, resolutions: [[1080, 2340], [2340, 1080]], ppi: 432, color: "Just Black", platform: "android", style: "edge" }),
  buildFrame({ id: "google-pixel-4-xl", name: "Google Pixel 4 XL", priority: 9, resolutions: [[1440, 3040], [3040, 1440]], ppi: 537, color: "Just Black", platform: "android", style: "edge" }),
  buildFrame({ id: "google-pixel-4", name: "Google Pixel 4", priority: 9, resolutions: [[1080, 2280], [2280, 1080]], ppi: 444, color: "Just Black", platform: "android", style: "edge" }),
  buildFrame({ id: "google-pixel-3-xl", name: "Google Pixel 3 XL", priority: 7, resolutions: [[1440, 2960], [2960, 1440]], ppi: 523, color: "Just Black", platform: "android", style: "edge" }),
  buildFrame({ id: "google-pixel-3", name: "Google Pixel 3", priority: 7, resolutions: [[1080, 2160], [2160, 1080]], ppi: 443, color: "Just Black", platform: "android", style: "edge" }),

  // ── HTC / Huawei / Motorola (Android, bezeled) ──
  buildFrame({ id: "htc-one-a9", name: "HTC One A9", priority: 6, resolutions: [[1080, 1920], [1920, 1080]], ppi: 441, color: "Black", platform: "android", style: "bezel" }),
  buildFrame({ id: "htc-one-m8", name: "HTC One M8", priority: 3, resolutions: [[1080, 1920], [1920, 1080]], ppi: 441, color: "Black", platform: "android", style: "bezel" }),
  buildFrame({ id: "huawei-p8", name: "Huawei P8", priority: 5, resolutions: [[1080, 1920], [1920, 1080]], ppi: 424, color: "Black", platform: "android", style: "bezel" }),
  buildFrame({ id: "motorola-moto-e", name: "Motorola Moto E", priority: 3, resolutions: [[540, 960], [960, 540]], ppi: 245, color: "Black", platform: "android", style: "bezel" }),
  buildFrame({ id: "motorola-moto-g", name: "Motorola Moto G", priority: 4, resolutions: [[1080, 1920], [1920, 1080]], ppi: 401, platform: "android", style: "bezel" }),

  // ── Nexus (Android, bezeled) ──
  buildFrame({ id: "nexus-4", name: "Nexus 4", priority: 7, resolutions: [[768, 1280], [1820, 768]], ppi: 318, platform: "android", style: "bezel" }),
  buildFrame({ id: "nexus-5x", name: "Nexus 5X", priority: 7, resolutions: [[1080, 1920], [1920, 1080]], ppi: 423, platform: "android", style: "bezel" }),
  buildFrame({ id: "nexus-6p", name: "Nexus 6P", priority: 7, resolutions: [[1440, 2560], [2560, 1440]], ppi: 518, platform: "android", style: "bezel" }),
  buildFrame({ id: "nexus-9", name: "Nexus 9", priority: 7, resolutions: [[1536, 2048], [2048, 1536]], ppi: 281, platform: "android", style: "tablet" }),

  // ── Samsung Galaxy (Android) ──
  buildFrame({ id: "samsung-galaxy-s21", name: "Samsung Galaxy S21", priority: 9, resolutions: [[1080, 2400], [2400, 1080]], ppi: 421, color: "Phantom Black", platform: "android", style: "edge" }),
  buildFrame({ id: "samsung-galaxy-note-10-plus", name: "Samsung Galaxy Note 10+", priority: 7, resolutions: [[1440, 3040], [3040, 1440]], ppi: 498, color: "Aura Black", platform: "android", style: "edge" }),
  buildFrame({ id: "samsung-galaxy-note-10", name: "Samsung Galaxy Note 10", priority: 6, resolutions: [[1080, 2280], [2280, 1080]], ppi: 401, color: "Aura Black", platform: "android", style: "edge" }),
  buildFrame({ id: "samsung-galaxy-note-5", name: "Samsung Galaxy Note 5", priority: 5, resolutions: [[1440, 2560], [2560, 1440]], ppi: 518, color: "Black", platform: "android", style: "bezel" }),
  buildFrame({ id: "samsung-galaxy-s10-plus", name: "Samsung Galaxy S10+", priority: 8, resolutions: [[1440, 3040], [3040, 1440]], ppi: 522, color: "Prism Black", platform: "android", style: "edge" }),
  buildFrame({ id: "samsung-galaxy-s10", name: "Samsung Galaxy S10", priority: 7, resolutions: [[1440, 3040], [3040, 1440]], ppi: 550, color: "Prism Black", platform: "android", style: "edge" }),
  buildFrame({ id: "samsung-galaxy-s9", name: "Samsung Galaxy S9", priority: 6, resolutions: [[1440, 2960], [2960, 1440]], ppi: 570, color: "Midnight Black", platform: "android", style: "edge" }),
  buildFrame({ id: "samsung-galaxy-s8", name: "Samsung Galaxy S8", priority: 5, resolutions: [[1440, 2960], [2960, 1440]], ppi: 570, color: "Midnight Black", platform: "android", style: "edge" }),
  buildFrame({ id: "samsung-galaxy-s7", name: "Samsung Galaxy S7", priority: 4, resolutions: [[1440, 2560], [2560, 1440]], ppi: 577, color: "Black", platform: "android", style: "bezel" }),
  buildFrame({ id: "samsung-galaxy-s5", name: "Samsung Galaxy S5", priority: 3, resolutions: [[1080, 1920], [1920, 1080]], ppi: 432, color: "Black", platform: "android", style: "bezel" }),
  buildFrame({ id: "samsung-galaxy-s3", name: "Samsung Galaxy S3", priority: 3, resolutions: [[720, 1280], [1280, 720]], ppi: 306, platform: "android", style: "bezel" }),
  buildFrame({ id: "samsung-galaxy-s-duos", name: "Samsung Galaxy S Duos", priority: 3, resolutions: [[480, 800], [800, 480]], ppi: 233, platform: "android", style: "bezel" }),
  buildFrame({ id: "samsung-galaxy-grand-prime", name: "Samsung Galaxy Grand Prime", priority: 5, resolutions: [[540, 960], [960, 540]], ppi: 220, color: "Black", platform: "android", style: "bezel" }),

  // ── Windows ──
  buildFrame({ id: "surface-pro-x", name: "Surface Pro X", priority: 1, resolutions: [[1920, 2880], [2880, 1920]], ppi: 267, color: "Black", platform: "any", style: "tablet" }),

  // ── Xiaomi ──
  buildFrame({ id: "xiaomi-mi-mix-alpha", name: "Xiaomi Mi Mix Alpha", priority: 1, resolutions: [[2088, 2250], [2250, 2088]], ppi: 388, platform: "android", style: "edge" }),
];

/**
 * Match a device by screenshot pixel dimensions. Returns the highest-priority
 * device whose resolution list contains `(width, height)` in either orientation.
 */
export function detectDeviceFromDimensions(
  width: number,
  height: number
): DeviceFrame | null {
  let best: DeviceFrame | null = null;
  for (const device of DEVICE_FRAMES) {
    // Platform-agnostic devices (Surface Pro X) are only detected by filename
    if (device.platform === "any") continue;
    for (const [w, h] of device.screenResolutions) {
      if (w === width && h === height) {
        if (!best || device.priority > best.priority) best = device;
        break;
      }
    }
  }
  return best;
}

/**
 * Match a device by filename substring. Mirrors Fastlane's
 * `Device.detect_device`: a device matches if the filename contains either
 * the formatted name or the slug id. Token separators `-`, `_`, and spaces
 * are treated as equivalent, and `.` inside numeric suffixes (e.g. `12.9`)
 * is optional. Returns the highest-priority match.
 */
export function detectDeviceFromFilename(filename: string): DeviceFrame | null {
  const lower = filename.toLowerCase();
  let best: DeviceFrame | null = null;

  const matchesToken = (candidate: string): boolean => {
    const pattern = candidate
      .toLowerCase()
      .replace(/[()]/g, "")
      .replace(/[.+^$*?|{}\\[\]]/g, "\\$&")
      .replace(/\\\./g, "\\.?")
      .replace(/[-_\s]+/g, "[-_ ]?");
    return new RegExp(pattern).test(lower);
  };

  for (const device of DEVICE_FRAMES) {
    if (matchesToken(device.name) || matchesToken(device.id)) {
      if (!best || device.priority > best.priority) best = device;
    }
  }
  return best;
}
