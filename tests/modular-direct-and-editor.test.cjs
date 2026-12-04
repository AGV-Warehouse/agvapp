const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const ROOT = path.resolve(__dirname, "..");

test("all declared web-assets.json entries exist on disk", () => {
  const assets = JSON.parse(fs.readFileSync(path.join(ROOT, "web-assets.json"), "utf8"));
  assert.ok(assets.includes("direct.html"));
  assert.ok(assets.includes("src/core/module-registry.js"));
  assert.ok(assets.includes("vendor/roslib.min.js"));
  for (const rel of assets) {
    assert.ok(fs.existsSync(path.join(ROOT, rel)), `Missing asset on disk: ${rel}`);
  }
});

test("module manifests validate cleanly and PortalModules merges backend descriptors", () => {
  const { validateModules } = require(path.join(ROOT, "tools", "check-modules.cjs"));
  const manifests = validateModules();
  assert.equal(manifests.length, 7);
  const direct = manifests.find((m) => m.id === "mode.direct_rosbridge");
  assert.ok(direct);
  assert.equal(direct.safetyClass, "UNSAFE_DIRECT");

  const PortalModules = require(path.join(ROOT, "src", "core", "module-registry.js"));
  const reg = new PortalModules.ModuleRegistry();
  reg.mergeBackend({
    kernel: { name: "Fleetserver + openTCS", opentcsVersion: "7.5.0" },
    modules: [
      { id: "pkg.map_workspace", name: "Map Workspace", kind: "feature", safetyClass: "SAFE_SUPERVISED", enabled: true },
    ],
  });
  assert.equal(reg.get("pkg.map_workspace").enabled, true);
  assert.match(PortalModules.safetyLabel("UNSAFE_DIRECT"), /直连非受控/);
  assert.match(PortalModules.safetyLabel("SAFE_SUPERVISED"), /安全受控/);
});

test("direct mode map.js grid transforms, object detection, and goalOverlay invariants hold", () => {
  const ctx = vm.createContext({ Math, Int8Array, Int32Array, Uint8Array });
  vm.runInContext(fs.readFileSync(path.join(ROOT, "src", "pages", "direct", "map.js"), "utf8"), ctx);
  const api = vm.runInContext(
    "({ worldToPixel, pixelToWorld, MAP_DETECTION_DEFAULTS, classifyMap, CELL_WALL, CELL_OBJECT, CELL_SPECK, CELL_NONE, goalOverlay, latestGoalStatus })",
    ctx,
  );

  const info = { resolution: 0.05, width: 100, height: 80, originX: -2.0, originY: -1.5 };
  const px = api.worldToPixel(info, 0.5, -0.25);
  const back = api.pixelToWorld(info, px.px, px.py);
  assert.ok(Math.abs(back.x - 0.5) < 1e-9);
  assert.ok(Math.abs(back.y - (-0.25)) < 1e-9);

  const w = 120, h = 120, data = new Int8Array(w * h).fill(0);
  const set = (c, r) => { data[r * w + c] = 100; };
  for (let c = 0; c < w; c++) set(c, 0);
  [[10, 60], [19, 60], [10, 69], [19, 69]].forEach(([c, r]) => set(c, r));
  set(114, 114);
  data[110 * w + 5] = -1;

  const { cellClass, boxes } = api.classifyMap({ info: { resolution: 0.05, width: w, height: h }, data }, api.MAP_DETECTION_DEFAULTS);
  assert.equal(cellClass[60], api.CELL_WALL);
  assert.equal(cellClass[60 * w + 10], api.CELL_OBJECT);
  assert.equal(cellClass[114 * w + 114], api.CELL_SPECK);
  assert.equal(cellClass[110 * w + 5], api.CELL_NONE);
  assert.ok(boxes.some((b) => b.col0 <= 10 && b.col1 >= 19 && b.row0 <= 60 && b.row1 >= 69));

  const overlay = api.goalOverlay({ x: 2, y: 0, sentAt: 0, planAt: null, failed: true }, [], { x: 0, y: 0 }, 0);
  assert.equal(overlay.style, "failed");
  const newest = api.latestGoalStatus([
    { goal_info: { goal_id: { uuid: [1] }, stamp: { sec: 10, nanosec: 0 } }, status: 4 },
    { goal_info: { goal_id: { uuid: [2] }, stamp: { sec: 20, nanosec: 0 } }, status: 6 },
  ]);
  assert.equal(newest.id, "2");
  assert.equal(newest.status, 6);
});

test("FleetAPI.dismissNotFoundReceipt removes only server-verified 404 receipts and rejects others", async () => {
  const values = new Map();
  const Events = class { constructor() {} addEventListener() {} };
  const fetch = async (url, options = {}) => {
    if (url.endsWith("/commands/missing-404")) {
      return {
        ok: false,
        status: 404,
        json: async () => ({
          protocolVersion: "1.0",
          error: { code: "REQUEST_NOT_FOUND", category: "protocol", message: "Unknown", retry: "correct_request" },
        }),
      };
    }
    const reqId = options.body ? JSON.parse(options.body).requestId : url.split("/").pop();
    return {
      ok: true,
      status: 200,
      json: async () => ({
        status: "UNKNOWN",
        protocolVersion: "1.0",
        requestId: reqId,
        updatedAt: new Date().toISOString(),
        result: null,
        error: null,
        resource: {},
        confirmation: "ok",
      }),
    };
  };

  const scope = {
    URL,
    location: { origin: "https://fleet.test" },
    localStorage: { getItem: (k) => values.get(k) || null, setItem: (k, v) => values.set(k, v) },
    navigator: { locks: { request: async (_name, fn) => fn() } },
    fetch,
    EventSource: Events,
    setInterval: () => 0,
    Date,
    crypto: require("node:crypto").webcrypto,
    Uint8Array,
  };
  vm.runInNewContext(fs.readFileSync(path.join(ROOT, "fleet-api.js"), "utf8"), scope);
  const api = new scope.FleetAPI(() => {}, () => {});
  api.key = "secret";
  api.configureDeployment({});
  api.authorized = true;

  await assert.rejects(() => api.order({ requestId: "missing-404", robotId: "R1", to: "A" }), /Query receipt/);
  await assert.rejects(() => api.dismissNotFoundReceipt("missing-404"), (err) => err.code === "RECEIPT_STILL_ACTIVE" && err.status === 409);

  await assert.rejects(() => api.queryReceipt("missing-404"), (err) => err.status === 404);
  const removed = await api.dismissNotFoundReceipt("missing-404");
  assert.equal(removed, true);
  assert.equal(api.receiptSnapshot().records.some((r) => r.envelope.requestId === "missing-404"), false);
});

test("direct console helpers normalize IP/URL inputs and localize navigation status notes", () => {
  const {
    normalizeRosUrl,
    translateOverlayNote,
    sanitizeExportName,
    occupancyGridToGrayscaleRgba,
    encodeOccupancyGridYaml,
  } = require(path.join(ROOT, "src", "pages", "direct", "direct-app.js"));
  assert.equal(normalizeRosUrl(""), "");
  assert.equal(normalizeRosUrl(" mock "), "mock");
  assert.equal(normalizeRosUrl("192.168.1.171"), "ws://192.168.1.171:9090");
  assert.equal(normalizeRosUrl("192.168.1.171:9090"), "ws://192.168.1.171:9090");
  assert.equal(normalizeRosUrl("wss://agv.local:9443"), "wss://agv.local:9443");
  assert.match(translateOverlayNote("No path after 5 s: stalled"), /已等待 5 秒仍未生成路径/);
  assert.equal(translateOverlayNote("Arriving..."), "即将到达目标点…");

  assert.equal(sanitizeExportName("site_map_v1"), "site_map_v1");
  assert.equal(sanitizeExportName("../bad"), "");
  assert.equal(sanitizeExportName(".hidden"), "");

  const mapMsg = {
    info: { resolution: 0.05, width: 2, height: 2, origin: { position: { x: -1.0, y: -2.0 } } },
    // row 0 (bottom of ROS grid): [-1, 0]; row 1 (top of ROS grid): [100, 50]
    data: [-1, 0, 100, 50],
  };
  const raster = occupancyGridToGrayscaleRgba(mapMsg);
  assert.equal(raster.width, 2);
  assert.equal(raster.height, 2);
  // PNG destRow=0 receives ROS row=1 ([100 -> 0, 50 -> 127]), destRow=1 receives ROS row=0 ([-1 -> 205, 0 -> 254]).
  assert.equal(raster.data[0], 0);
  assert.equal(raster.data[4], 127);
  assert.equal(raster.data[8], 205);
  assert.equal(raster.data[12], 254);

  const yamlText = encodeOccupancyGridYaml(mapMsg.info, "site_map_v1.png");
  assert.match(yamlText, /^image: site_map_v1\.png/m);
  assert.match(yamlText, /resolution: 0\.05/);
  assert.match(yamlText, /origin: \[-1, -2, 0\.0\]/);
});

test("tools/serve_direct.py only exposes allowlisted direct assets on disk", () => {
  const src = fs.readFileSync(path.join(ROOT, "tools", "serve_direct.py"), "utf8");
  const match = src.match(/DIRECT_ALLOWLIST\s*=\s*\(([\s\S]*?)\)/);
  assert.ok(match);
  const items = Array.from(match[1].matchAll(/'([^']+)'/g)).map((m) => m[1]);
  assert.ok(items.includes("direct.html"));
  assert.ok(!items.includes("index.html"));
  for (const rel of items) {
    assert.ok(fs.existsSync(path.join(ROOT, rel)), `serve_direct allowlist file missing: ${rel}`);
  }
});
