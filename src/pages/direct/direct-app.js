/* Single-robot UNSAFE_DIRECT rosbridge control console.
 * Physically separate from index.html (SAFE_SUPERVISED) and intended only when
 * on-robot fleet_bridge / openTCS is stopped.
 */
(function (root) {
  "use strict";

  const LAST_WS_KEY = "agv.direct.lastWsUrl";
  const DETECTION_STORAGE_KEY = "agv.mapDetection";
  const DEFAULT_WS_URL = "ws://192.168.1.171:9090";

  // Deliberately conservative direct jog speeds.
  const JOG_LINEAR = 0.1; // m/s
  const JOG_ANGULAR = 0.3; // rad/s
  const JOG_VECTORS = {
    forward: [JOG_LINEAR, 0],
    backward: [-JOG_LINEAR, 0],
    left: [0, JOG_ANGULAR],
    right: [0, -JOG_ANGULAR],
  };
  const HEADING_DRAG_MIN_M = 0.15;

  const DETECTION_SLIDERS = [
    { key: "wallGap", label: "墙体缝隙合并上限", min: 0, max: 0.4, step: 0.025, unit: " 米" },
    { key: "wallMinLength", label: "墙体判定最小长度", min: 0.3, max: 4, step: 0.1, unit: " 米" },
    { key: "objectLink", label: "障碍点合并距离", min: 0, max: 1.2, step: 0.05, unit: " 米" },
    { key: "objectMaxSize", label: "单个障碍物上限", min: 0.3, max: 3, step: 0.1, unit: " 米" },
    { key: "objectMinDots", label: "成框最少像素团", min: 1, max: 8, step: 1, unit: "" },
  ];

  function normalizeRosUrl(raw) {
    const val = String(raw || "").trim();
    if (!val) return "";
    if (val.toLowerCase() === "mock") return "mock";
    if (/^wss?:\/\//i.test(val)) return val;
    const hostPort = val.replace(/^\/+/, "");
    return hostPort.includes(":") ? `ws://${hostPort}` : `ws://${hostPort}:9090`;
  }

  function translateOverlayNote(note) {
    if (!note) return "";
    if (note === "Planning a path...") return "正在规划路径…";
    if (note === "Arriving...") return "即将到达目标点…";
    if (note === "Following the planned path.") return "正在沿规划路径行驶。";
    if (note.startsWith("Nav2 gave up")) {
      return "Nav2 无法规划到达目标点的路径。若小车在图上位置有偏差，请先「设定位姿」。";
    }
    const noPath = /^No path after (\d+) s/.exec(note);
    if (noPath) return `已等待 ${noPath[1]} 秒仍未生成路径：请确认目标点可达或先「设定位姿」。`;
    const stalePath = /^Path is (\d+) s old/.exec(note);
    if (stalePath) return `路径已 ${stalePath[1]} 秒未刷新：重规划受阻，前方可能有障碍物。`;
    return note;
  }

  root.DirectConsoleHelpers = { normalizeRosUrl, translateOverlayNote };
  if (typeof module === "object" && module.exports) {
    module.exports = { normalizeRosUrl, translateOverlayNote };
  }
  if (typeof document === "undefined") return;

  function initDirectPage() {
    const $ = (id) => document.getElementById(id);
    const els = {
      connectForm: $("directConnectForm"),
      wsInput: $("directWsUrl"),
      connectBtn: $("directConnectBtn"),
      disconnectBtn: $("directDisconnectBtn"),
      mockBtn: $("directMockBtn"),
      startMockBtn: $("directStartMockBtn"),
      focusConnectBtn: $("directFocusConnectBtn"),
      httpsWarn: $("directHttpsWarn"),
      connectionPill: $("connectionPill"),
      robotState: $("robotState"),
      mapCanvas: $("mapCanvas"),
      onboarding: $("directOnboarding"),
      gesturePill: $("directGesturePill"),
      estopReal: $("estopReal"),
      jogPad: $("jogPad"),
      armSetPose: $("armSetPose"),
      armSendGoal: $("armSendGoal"),
      cancelGoalButton: $("cancelGoalButton"),
      mapActionHint: $("mapActionHint"),
      navStatus: $("navStatus"),
      locationValue: $("locationValue"),
      headingValue: $("headingValue"),
      rosUrlLabel: $("rosUrlLabel"),
      detectionSummary: $("detectionSummary"),
      detectionControls: $("detectionControls"),
      detectionReset: $("detectionReset"),
      logPanelMode: $("logPanelMode"),
      commsLog: $("commsLog"),
    };

    const MAX_LOG_LINES = 50;
    function logMessage(text) {
      const time = new Date().toLocaleTimeString("zh-CN", { hour12: false });
      const item = document.createElement("li");
      item.textContent = `${time} · ${text}`;
      els.commsLog.prepend(item);
      while (els.commsLog.children.length > MAX_LOG_LINES) {
        els.commsLog.removeChild(els.commsLog.lastElementChild);
      }
    }

    function checkHttpsWarning(currentVal) {
      if (!els.httpsWarn) return;
      const val = String(currentVal || "").trim().toLowerCase();
      els.httpsWarn.hidden = !(
        root.location.protocol === "https:" &&
        val !== "mock" &&
        !val.startsWith("wss://")
      );
    }

    function openWithRos(target) {
      const next = new URL(root.location.href);
      if (target) next.searchParams.set("ros", target);
      else next.searchParams.delete("ros");
      root.location.assign(next.toString());
    }

    let savedWs = "";
    try {
      savedWs = root.localStorage.getItem(LAST_WS_KEY) || "";
    } catch (_) {
      savedWs = "";
    }

    const rawParam = new URLSearchParams(root.location.search).get("ros");
    const rosTarget = rawParam ? normalizeRosUrl(rawParam) : "";
    if (rosTarget && rosTarget !== "mock") {
      els.wsInput.value = rosTarget;
      try {
        root.localStorage.setItem(LAST_WS_KEY, rosTarget);
      } catch (_) {}
    } else if (savedWs) {
      els.wsInput.value = savedWs;
    } else {
      els.wsInput.value = DEFAULT_WS_URL;
    }

    checkHttpsWarning(rosTarget || els.wsInput.value);
    els.wsInput.addEventListener("input", () => checkHttpsWarning(els.wsInput.value));

    els.connectForm.addEventListener("submit", (event) => {
      event.preventDefault();
      const target = normalizeRosUrl(els.wsInput.value);
      if (!target) {
        els.wsInput.focus();
        return;
      }
      if (target !== "mock") {
        try {
          root.localStorage.setItem(LAST_WS_KEY, target);
        } catch (_) {}
      }
      openWithRos(target);
    });

    const enterMock = () => openWithRos("mock");
    els.mockBtn.addEventListener("click", enterMock);
    els.startMockBtn.addEventListener("click", enterMock);
    els.focusConnectBtn.addEventListener("click", () => {
      els.wsInput.focus();
      els.wsInput.select();
    });
    els.disconnectBtn.addEventListener("click", () => openWithRos(""));

    function setControlsEnabled(enabled) {
      [els.armSetPose, els.armSendGoal, els.cancelGoalButton, els.estopReal].forEach((btn) => {
        btn.disabled = !enabled;
      });
      els.jogPad.querySelectorAll("button").forEach((btn) => {
        btn.disabled = !enabled;
      });
    }

    if (!rosTarget) {
      setControlsEnabled(false);
      els.mapCanvas.hidden = true;
      els.onboarding.hidden = false;
      els.disconnectBtn.hidden = true;
      els.mockBtn.hidden = false;
      els.logPanelMode.textContent = "待机（未连接）";
      els.mapActionHint.textContent = "请先在上方填写小车 IP 连接，或点击左侧「进入离线演练」。";
      logMessage("已就绪：等待输入实车 rosbridge 地址或启动离线演练。");
      root.PortalUpdates?.ready?.();
      return;
    }

    const isMock = rosTarget === "mock";
    els.onboarding.hidden = true;
    els.mapCanvas.hidden = false;
    els.disconnectBtn.hidden = false;
    els.mockBtn.hidden = isMock;
    els.rosUrlLabel.textContent = isMock ? "离线模拟小车 (?ros=mock)" : rosTarget;
    els.logPanelMode.textContent = isMock ? "离线演练" : "实车直连";
    root.PortalUpdates?.ready?.();

    const bridge = isMock ? createMockBridge() : createRosBridge(rosTarget);
    const ctx = els.mapCanvas.getContext("2d");

    let mapInfo = null;
    let baseImageData = null;
    let latestPose = null;
    let plannedPath = [];
    let goal = null;
    let lastGoalId = null;
    let lastOverlayStyle = null;
    let boxRects = null;
    let connected = false;
    let armed = null; // "pose" | "goal" | null
    let drag = null;
    let mapMsgCache = null;
    let repaintQueued = false;

    function loadDetection() {
      const settings = { ...MAP_DETECTION_DEFAULTS };
      let stored = {};
      try {
        stored = JSON.parse(root.localStorage.getItem(DETECTION_STORAGE_KEY)) || {};
      } catch (_) {
        stored = {};
      }
      DETECTION_SLIDERS.forEach(({ key, min, max }) => {
        const value = Number(stored[key]);
        if (Number.isFinite(value)) settings[key] = Math.min(max, Math.max(min, value));
      });
      return settings;
    }

    let detection = loadDetection();

    function saveDetection() {
      try {
        root.localStorage.setItem(DETECTION_STORAGE_KEY, JSON.stringify(detection));
      } catch (_) {}
    }

    function syncDetectionControls() {
      DETECTION_SLIDERS.forEach(({ key, unit }) => {
        const range = els.detectionControls.querySelector(`[data-key="${key}"]`);
        const out = els.detectionControls.querySelector(`[data-out="${key}"]`);
        if (range) range.value = detection[key];
        if (out) out.textContent = `${+detection[key].toFixed(3)}${unit}`;
      });
    }

    els.detectionControls.innerHTML = DETECTION_SLIDERS.map(
      ({ key, label, min, max, step }) => `
        <label class="detect-row">
          <span>${label}<b data-out="${key}"></b></span>
          <input type="range" data-key="${key}" min="${min}" max="${max}" step="${step}" />
        </label>`,
    ).join("");
    syncDetectionControls();

    function updateConnectionUI(isConnected) {
      els.connectionPill.className = "conn-pill";
      els.robotState.className = "state-chip";
      if (isConnected) {
        els.connectionPill.classList.add(isMock ? "state-mock" : "state-online");
        els.connectionPill.textContent = isMock ? "离线演练中" : "已连接实车";
        els.robotState.classList.add(isMock ? "is-mock" : "is-live");
        els.robotState.textContent = isMock ? "模拟车在线" : "实车在线";
      } else {
        els.connectionPill.classList.add("state-offline");
        els.connectionPill.textContent = "连接已断开";
        els.robotState.classList.add("is-error");
        els.robotState.textContent = "离线";
      }
    }

    els.connectionPill.className = "conn-pill state-connecting";
    els.connectionPill.textContent = isMock ? "正在加载演练环境…" : "正在连接 rosbridge…";

    function dragYaw(current) {
      const dx = current.to.x - current.from.x;
      const dy = current.to.y - current.from.y;
      if (Math.hypot(dx, dy) < HEADING_DRAG_MIN_M) return latestPose ? latestPose.yaw : 0;
      return Math.atan2(dy, dx);
    }

    function setArmed(mode) {
      armed = mode;
      els.armSetPose.classList.toggle("armed", mode === "pose");
      els.armSendGoal.classList.toggle("armed", mode === "goal");
      els.mapCanvas.classList.toggle("armed", Boolean(mode));
      if (mode === "pose") {
        els.gesturePill.hidden = false;
        els.gesturePill.textContent = "当前工具：设定位姿（在地图点击并拖动车头方向）";
        els.mapActionHint.textContent = "请在左侧地图点击位置并按住拖动朝向，松手即发布 /initialpose。";
      } else if (mode === "goal") {
        els.gesturePill.hidden = false;
        els.gesturePill.textContent = "当前工具：点图导航（点击目标点，可拖动设定到达朝向）";
        els.mapActionHint.textContent = "请在左侧地图点击目的地，拖动设定到达朝向，松手即下发 /goal_pose。";
      } else {
        els.gesturePill.hidden = true;
        els.gesturePill.textContent = "";
        els.mapActionHint.textContent = connected
          ? "点上方「设定位姿」或「点图导航」后在地图操作；或直接按住点动按钮驾驶。"
          : "正在等待 rosbridge 连接建立…";
      }
    }

    function clearGoal() {
      goal = null;
      plannedPath = [];
    }

    function showOverlayNote(overlay) {
      const zhNote = translateOverlayNote(overlay.note);
      els.navStatus.textContent = zhNote;
      els.navStatus.className = `nav-status${overlay.style ? ` style-${overlay.style}` : ""}`;
      if (overlay.style !== lastOverlayStyle && ["stuck", "stale", "failed"].includes(overlay.style)) {
        logMessage(zhNote);
      }
      lastOverlayStyle = overlay.style;
    }

    function redraw() {
      if (!mapInfo || !baseImageData) return;
      ctx.putImageData(baseImageData, 0, 0);
      const overlay = goalOverlay(goal, plannedPath, latestPose, Date.now());
      if (overlay.style) {
        const straight = ["waiting", "stuck", "failed"].includes(overlay.style);
        drawPath(ctx, mapInfo, overlay.line, { color: OVERLAY_COLORS[overlay.style], dashed: straight });
      }
      if (goal) {
        drawPoseMarker(ctx, mapInfo, goal, {
          color: OVERLAY_COLORS[overlay.style] || OVERLAY_COLORS.plan,
          radiusMeters: 0.1,
        });
      }
      showOverlayNote(overlay);
      if (drag) {
        const yaw = dragYaw(drag);
        drawPoseMarker(ctx, mapInfo, { ...drag.from, yaw }, {
          color: armed === "pose" ? "#b7791f" : "#2563eb",
          radiusMeters: 0.18,
        });
      }
      if (latestPose) {
        drawPoseMarker(ctx, mapInfo, latestPose, connected ? undefined : { color: "#94a3b8" });
      }
    }

    function paintMap() {
      const result = classifyMap(mapMsgCache, detection);
      mapInfo = renderOccupancyGrid(els.mapCanvas, mapMsgCache, result.cellClass);
      drawObjectBoxes(ctx, mapInfo, result.boxes);
      boxRects = boxesToWorldRects(mapInfo, result.boxes);
      baseImageData = ctx.getImageData(0, 0, els.mapCanvas.width, els.mapCanvas.height);
      els.detectionSummary.textContent = `${result.walls} 面墙 · ${result.boxes.length} 个障碍`;
      redraw();
      return result;
    }

    function publishBoxes() {
      if (!connected || !boxRects) return;
      bridge.publishBoxes(boxRects);
      logMessage(`/object_boxes -> 已同步 ${boxRects.length / 4} 个避障边框`);
    }

    setControlsEnabled(false);

    bridge.onConnectionChange((isConnected) => {
      connected = isConnected;
      updateConnectionUI(isConnected);
      if (!isConnected) bridge.stopJog();
      setControlsEnabled(isConnected);
      if (!isConnected) setArmed(null);
      else setArmed(armed);
      logMessage(isConnected ? (isMock ? "已启动离线模拟小车" : `已连接至 ${rosTarget}`) : "与 rosbridge 断开连接");
      redraw();
    });

    bridge.onMap((mapMsg) => {
      mapMsgCache = mapMsg;
      const result = paintMap();
      publishBoxes();
      const res = +mapInfo.resolution.toFixed(4);
      logMessage(`收到 /map (${mapInfo.width}×${mapInfo.height} @ ${res} 米)：墙体 ${result.walls}，障碍 ${result.boxes.length}`);
    });

    bridge.onPose((pose) => {
      latestPose = pose;
      els.locationValue.textContent = `${pose.x.toFixed(2)}, ${pose.y.toFixed(2)} 米`;
      els.headingValue.textContent = `${((pose.yaw * 180) / Math.PI).toFixed(0)}°`;
      redraw();
    });

    bridge.onPath((path) => {
      plannedPath = path;
      if (goal && path.length > 1) goal.planAt = Date.now();
      redraw();
    });

    bridge.onGoalStatus(({ id, status }) => {
      lastGoalId = id;
      if (!goal) return;
      if (goal.id == null) {
        if (id === goal.prevId) return;
        goal.id = id;
      }
      if (id !== goal.id) return;
      if (status === GOAL_STATUS.SUCCEEDED) {
        logMessage("导航完成：已到达目标点");
        clearGoal();
      } else if (status === GOAL_STATUS.CANCELED) {
        logMessage("导航已取消");
        clearGoal();
      } else if (status === GOAL_STATUS.ABORTED) {
        goal.failed = true;
        plannedPath = [];
      }
      redraw();
    });

    root.setInterval(() => {
      if (!goal) return;
      const now = Date.now();
      if (goal.planAt != null && !goal.failed && !pathAhead(plannedPath, latestPose).length && now - goal.planAt > 5000) {
        clearGoal();
      }
      redraw();
    }, 1000);

    els.detectionControls.addEventListener("input", (event) => {
      const key = event.target.dataset.key;
      if (!key) return;
      detection[key] = Number(event.target.value);
      syncDetectionControls();
      saveDetection();
      if (mapMsgCache && !repaintQueued) {
        repaintQueued = true;
        root.requestAnimationFrame(() => {
          repaintQueued = false;
          paintMap();
        });
      }
    });

    els.detectionControls.addEventListener("change", () => {
      if (!mapMsgCache) return;
      paintMap();
      publishBoxes();
    });

    els.detectionReset.addEventListener("click", () => {
      detection = { ...MAP_DETECTION_DEFAULTS };
      saveDetection();
      syncDetectionControls();
      if (!mapMsgCache) return;
      paintMap();
      publishBoxes();
    });

    els.armSetPose.addEventListener("click", () => setArmed(armed === "pose" ? null : "pose"));
    els.armSendGoal.addEventListener("click", () => setArmed(armed === "goal" ? null : "goal"));

    function worldAt(event) {
      const point = canvasPointToPixel(els.mapCanvas, event.clientX, event.clientY);
      if (!isInsideGrid(mapInfo, point)) return null;
      return pixelToWorld(mapInfo, point.px, point.py);
    }

    els.mapCanvas.addEventListener("pointerdown", (event) => {
      if (!armed || !mapInfo || !connected) return;
      const world = worldAt(event);
      if (!world) return;
      drag = { from: world, to: world };
      els.mapCanvas.setPointerCapture(event.pointerId);
      redraw();
    });

    els.mapCanvas.addEventListener("pointermove", (event) => {
      if (!drag) return;
      const point = canvasPointToPixel(els.mapCanvas, event.clientX, event.clientY);
      drag.to = pixelToWorld(mapInfo, point.px, point.py);
      redraw();
    });

    function finishDrag(event) {
      if (!drag) return;
      const target = drag.from;
      const yaw = dragYaw(drag);
      const mode = armed;
      drag = null;
      if (els.mapCanvas.hasPointerCapture(event.pointerId)) {
        els.mapCanvas.releasePointerCapture(event.pointerId);
      }
      setArmed(null);
      const degrees = ((yaw * 180) / Math.PI).toFixed(0);
      if (mode === "pose") {
        bridge.cancel();
        clearGoal();
        bridge.setPose(target.x, target.y, yaw);
        logMessage(`/initialpose -> (${target.x.toFixed(2)}, ${target.y.toFixed(2)}) 朝向 ${degrees}°（已取消旧目标）`);
      } else if (mode === "goal") {
        goal = { x: target.x, y: target.y, yaw, sentAt: Date.now(), planAt: null, failed: false, id: null, prevId: lastGoalId };
        plannedPath = [];
        bridge.sendGoal(target.x, target.y, yaw);
        logMessage(`/goal_pose -> (${target.x.toFixed(2)}, ${target.y.toFixed(2)}) 朝向 ${degrees}°`);
      }
      redraw();
    }

    els.mapCanvas.addEventListener("pointerup", finishDrag);
    els.mapCanvas.addEventListener("pointercancel", (event) => {
      drag = null;
      if (els.mapCanvas.hasPointerCapture(event.pointerId)) {
        els.mapCanvas.releasePointerCapture(event.pointerId);
      }
      redraw();
    });

    els.cancelGoalButton.addEventListener("click", () => {
      clearGoal();
      redraw();
      bridge.cancel((result, error) => {
        if (error) logMessage(`取消导航失败：${error}`);
        else logMessage(`已请求取消导航（${(result?.goals_canceling || []).length} 个）`);
      });
    });

    let holdingDir = null;
    const jogLabels = { forward: "前进", backward: "后退", left: "左转", right: "右转" };

    function startJog(dir) {
      const vector = JOG_VECTORS[dir];
      if (!vector || !connected) return;
      if (holdingDir === dir) return;
      if (holdingDir) {
        els.jogPad.querySelector(`[data-jog="${holdingDir}"]`)?.classList.remove("holding");
      }
      holdingDir = dir;
      els.jogPad.querySelector(`[data-jog="${dir}"]`)?.classList.add("holding");
      bridge.jog(vector[0], vector[1]);
      logMessage(`/cmd_vel 点动 ${jogLabels[dir] || dir} (${vector[0]} m/s, ${vector[1]} rad/s)`);
    }

    function endJog(reason) {
      bridge.stopJog();
      if (holdingDir) {
        els.jogPad.querySelector(`[data-jog="${holdingDir}"]`)?.classList.remove("holding");
        logMessage(`/cmd_vel 停止${reason ? `（${reason}）` : ""}`);
        holdingDir = null;
      }
    }

    function triggerEstop(source) {
      bridge.stopJog();
      if (holdingDir) {
        els.jogPad.querySelector(`[data-jog="${holdingDir}"]`)?.classList.remove("holding");
        holdingDir = null;
      }
      bridge.cancel();
      clearGoal();
      setArmed(null);
      redraw();
      logMessage(`急停触发（${source}）：已清零 /cmd_vel 并取消所有导航`);
    }

    els.jogPad.addEventListener("pointerdown", (event) => {
      const button = event.target.closest("[data-jog]");
      if (!button || button.disabled) return;
      event.preventDefault();
      const dir = button.dataset.jog;
      if (dir === "stop") {
        endJog("点击停止");
        return;
      }
      startJog(dir);
    });

    ["pointerup", "pointerleave", "pointercancel"].forEach((type) => {
      els.jogPad.addEventListener(type, () => {
        if (holdingDir) endJog(type === "pointerleave" ? "移出按钮" : null);
      });
    });
    root.addEventListener("pointerup", () => {
      if (holdingDir) endJog(null);
    });
    root.addEventListener("pointercancel", () => {
      if (holdingDir) endJog(null);
    });

    const KEY_TO_DIR = {
      KeyW: "forward",
      ArrowUp: "forward",
      KeyS: "backward",
      ArrowDown: "backward",
      KeyA: "left",
      ArrowLeft: "left",
      KeyD: "right",
      ArrowRight: "right",
    };

    document.addEventListener("keydown", (event) => {
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      if (event.target.closest("input, textarea, select")) return;
      if (event.code === "Escape" && armed) {
        event.preventDefault();
        setArmed(null);
        return;
      }
      if (!connected) return;
      if (event.code === "Space") {
        event.preventDefault();
        if (!event.repeat) triggerEstop("空格键");
        return;
      }
      const dir = KEY_TO_DIR[event.code];
      if (dir && !event.repeat) {
        event.preventDefault();
        startJog(dir);
      }
    });

    document.addEventListener("keyup", (event) => {
      const dir = KEY_TO_DIR[event.code];
      if (dir && holdingDir === dir) {
        endJog("松开键盘");
      }
    });

    root.addEventListener("blur", () => endJog("窗口失焦"));
    root.addEventListener("pagehide", () => endJog("离开页面"));
    document.addEventListener("visibilitychange", () => {
      if (document.hidden) endJog("标签页隐藏");
    });

    els.estopReal.addEventListener("click", () => triggerEstop("急停按钮"));
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", initDirectPage, { once: true });
  } else {
    initDirectPage();
  }
})(typeof window !== "undefined" ? window : globalThis);
