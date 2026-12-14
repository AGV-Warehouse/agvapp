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

  function sanitizeExportName(raw) {
    const clean = String(raw || "").trim();
    if (!clean || clean.includes("..") || clean.includes("/") || clean.includes("\\") || !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/.test(clean)) {
      return "";
    }
    return clean;
  }

  function occupancyGridToGrayscaleRgba(mapMsg) {
    const info = mapMsg && mapMsg.info;
    const raw = mapMsg && mapMsg.data;
    if (!info || !raw || !info.width || !info.height) {
      throw new Error("Invalid OccupancyGrid message");
    }
    const width = Number(info.width);
    const height = Number(info.height);
    const rgba = new Uint8ClampedArray(width * height * 4);
    for (let row = 0; row < height; row++) {
      const destRow = height - 1 - row;
      for (let col = 0; col < width; col++) {
        const val = raw[row * width + col];
        let gray;
        if (val < 0) gray = 205;
        else if (val >= 100) gray = 0;
        else gray = Math.round(254 * (1 - val / 100));
        const idx = (destRow * width + col) * 4;
        rgba[idx] = gray;
        rgba[idx + 1] = gray;
        rgba[idx + 2] = gray;
        rgba[idx + 3] = 255;
      }
    }
    return { width, height, data: rgba };
  }

  function encodeOccupancyGridYaml(info, imageFile) {
    const res = Number(info.resolution);
    const ox = Number(info.origin?.position?.x ?? info.originX ?? 0);
    const oy = Number(info.origin?.position?.y ?? info.originY ?? 0);
    return [
      `image: ${imageFile}`,
      `resolution: ${+res.toFixed(6)}`,
      `origin: [${+ox.toFixed(6)}, ${+oy.toFixed(6)}, 0.0]`,
      "negate: 0",
      "occupied_thresh: 0.65",
      "free_thresh: 0.196",
      "",
    ].join("\n");
  }

  root.DirectConsoleHelpers = {
    normalizeRosUrl,
    translateOverlayNote,
    sanitizeExportName,
    occupancyGridToGrayscaleRgba,
    encodeOccupancyGridYaml,
  };
  if (typeof module === "object" && module.exports) {
    module.exports = root.DirectConsoleHelpers;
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
      exploreStateBadge: $("exploreStateBadge"),
      controlModeBadge: $("controlModeBadge"),
      enterMappingBtn: $("enterMappingBtn"),
      exitMappingBtn: $("exitMappingBtn"),
      exploreSummary: $("exploreSummary"),
      exploreAlert: $("exploreAlert"),
      startExploreBtn: $("startExploreBtn"),
      pauseExploreBtn: $("pauseExploreBtn"),
      saveMapName: $("saveMapName"),
      saveMapRobotBtn: $("saveMapRobotBtn"),
      exportMapLocalBtn: $("exportMapLocalBtn"),
      sendMapToEditorBtn: $("sendMapToEditorBtn"),
      locationValue: $("locationValue"),
      headingValue: $("headingValue"),
      poseSourceValue: $("poseSourceValue"),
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
      [
        els.armSetPose,
        els.armSendGoal,
        els.cancelGoalButton,
        els.estopReal,
        els.startExploreBtn,
        els.pauseExploreBtn,
        els.enterMappingBtn,
        els.exitMappingBtn,
        els.saveMapRobotBtn,
        els.exportMapLocalBtn,
        els.sendMapToEditorBtn,
      ].forEach((btn) => {
        if (btn) btn.disabled = !enabled;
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

    let lastBoxesKey = "";
    let lastLoggedMapRes = "";
    let lastExploreState = "";
    let lastExploreProblem = "";

    function publishBoxes() {
      if (!connected || !boxRects) return;
      const key = boxRects.map((v) => v.toFixed(2)).join(",");
      if (key === lastBoxesKey) return;
      lastBoxesKey = key;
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
      const mapKey = `${mapInfo.width}x${mapInfo.height}@${res}`;
      if (mapKey !== lastLoggedMapRes) {
        lastLoggedMapRes = mapKey;
        logMessage(`收到 /map (${mapInfo.width}×${mapInfo.height} @ ${res} 米)：墙体 ${result.walls}，障碍 ${result.boxes.length}`);
      }
    });

    bridge.onPose((pose) => {
      latestPose = pose;
      els.locationValue.textContent = `${pose.x.toFixed(2)}, ${pose.y.toFixed(2)} 米`;
      els.headingValue.textContent = `${((pose.yaw * 180) / Math.PI).toFixed(0)}°`;
      if (els.poseSourceValue) {
        els.poseSourceValue.textContent = pose.source === "slam" ? "SLAM (/pose)" : "AMCL (/amcl_pose)";
      }
      redraw();
    });

    if (typeof bridge.onExploreStatus === "function") {
      const stateMeta = {
        IDLE: { label: "未运行", cls: "state-chip" },
        EXPLORING: { label: "自动探索中", cls: "state-chip is-live" },
        PAUSED: { label: "已暂停", cls: "state-chip is-paused" },
        COMPLETED: { label: "扫图完成", cls: "state-chip is-live" },
        ERROR: { label: "扫图异常", cls: "state-chip is-error" },
      };
      bridge.onExploreStatus((st) => {
        const info = stateMeta[st.state] || stateMeta.IDLE;
        if (els.exploreStateBadge) {
          els.exploreStateBadge.className = info.cls;
          els.exploreStateBadge.textContent = info.label;
        }
        if (els.exploreSummary) {
          els.exploreSummary.textContent = `${st.reason || info.label}（待探边界 ${st.frontiersCount ?? 0} · 已探点 ${st.visitedGoals ?? 0}）`;
        }
        // The robot pauses itself with a reason (e.g. too close to an obstacle to start safely): show it, not just "paused".
        const problem = st.state === "ERROR" || (st.state === "PAUSED" && st.reason && st.reason !== "自动扫图已暂停") ? st.reason || info.label : "";
        if (els.exploreAlert) {
          els.exploreAlert.hidden = !problem;
          els.exploreAlert.textContent = problem;
        }
        if (problem && problem !== lastExploreProblem) logMessage(`自动扫图停止：${problem}`);
        lastExploreProblem = problem;
        if (st.state !== lastExploreState) {
          lastExploreState = st.state;
          if (st.state === "COMPLETED") {
            logMessage("自动扫图完成：可点击「保存到小车」或「下载 ROS 地图」导出结果。");
          } else if (st.state === "ERROR") {
            logMessage(`自动扫图异常：${st.reason || "请检查机器人状态"}`);
          }
        }
      });
    }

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
      bridge.setExploreEnabled?.(false);
      bridge.cancel();
      clearGoal();
      setArmed(null);
      redraw();
      logMessage(`急停触发（${source}）：已清零 /cmd_vel 并停止自动探索与导航`);
    }

    function readSafeMapName() {
      const name = sanitizeExportName(els.saveMapName?.value || "");
      if (!name) {
        logMessage("地图名称无效：仅允许字母、数字、点、下划线和短横线，且不能以点开头。");
        els.saveMapName?.focus();
        return "";
      }
      return name;
    }

    function triggerDownload(filename, blob) {
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      root.setTimeout(() => URL.revokeObjectURL(url), 1000);
    }

    async function exportGrayscalePngDataUrl() {
      const { width, height, data } = occupancyGridToGrayscaleRgba(mapMsgCache);
      const off = document.createElement("canvas");
      off.width = width;
      off.height = height;
      const offCtx = off.getContext("2d");
      const imgData = offCtx.createImageData(width, height);
      imgData.data.set(data);
      offCtx.putImageData(imgData, 0, 0);
      return off.toDataURL("image/png");
    }

    let controlMode = "";
    if (typeof bridge.onControlMode === "function") {
      const modeMeta = {
        fleet: { label: "车队模式", cls: "state-chip" },
        mapping_slam: { label: "建图模式", cls: "state-chip is-live" },
        switching: { label: "切换中…", cls: "state-chip is-paused" },
      };
      bridge.onControlMode((st) => {
        const info = modeMeta[st.mode] || { label: st.mode || "未知", cls: "state-chip" };
        els.controlModeBadge.className = info.cls;
        els.controlModeBadge.textContent = info.label;
        els.controlModeBadge.title = st.detail || "";
        if (st.mode !== controlMode) {
          controlMode = st.mode;
          logMessage(`车端模式：${info.label}${st.detail ? `（${st.detail}）` : ""}`);
        }
      });
    }
    const requestMappingMode = (enabled) => {
      if (!connected) return;
      const label = enabled ? "切换到建图模式" : "返回车队模式";
      const question = enabled
        ? "切换到建图模式会停止车端车队程序（车队里该车将离线），并启动 SLAM 与自动探索。确认车辆已停稳、没有车队任务在执行？"
        : "返回车队模式会停止建图（未保存的地图会丢失），并重启车队程序。确认已保存需要的地图？";
      if (!root.confirm(question)) return;
      if (!enabled) bridge.setExploreEnabled?.(false);
      els.enterMappingBtn.disabled = els.exitMappingBtn.disabled = true;
      logMessage(`已请求：${label}…`);
      bridge.setMappingMode(enabled, (res) => {
        els.enterMappingBtn.disabled = els.exitMappingBtn.disabled = !connected;
        logMessage(res.success ? `${label}：车端已开始切换` : `${label}被拒绝：${res.message || "未知原因"}`);
      });
    };
    els.enterMappingBtn?.addEventListener("click", () => requestMappingMode(true));
    els.exitMappingBtn?.addEventListener("click", () => requestMappingMode(false));

    if (els.startExploreBtn) {
      els.startExploreBtn.addEventListener("click", () => {
        if (controlMode && controlMode !== "mapping_slam") {
          logMessage("车端不在建图模式：请先点「切换到建图模式」。");
          return;
        }
        if (!connected) return;
        setArmed(null);
        bridge.setExploreEnabled?.(true);
        logMessage("已下发：开始自动探索建图");
      });
    }

    if (els.pauseExploreBtn) {
      els.pauseExploreBtn.addEventListener("click", () => {
        if (!connected) return;
        bridge.setExploreEnabled?.(false);
        logMessage("已下发：暂停自动扫图");
      });
    }

    if (els.saveMapRobotBtn) {
      els.saveMapRobotBtn.addEventListener("click", () => {
        if (!connected) return;
        const name = readSafeMapName();
        if (!name) return;
        els.saveMapRobotBtn.disabled = true;
        logMessage(`正在保存地图到小车：${name}…`);
        bridge.saveMapOnRobot?.(name, (res) => {
          els.saveMapRobotBtn.disabled = !connected;
          if (res?.ok) {
            logMessage(`小车已保存地图：${res.yamlPath}`);
          } else {
            logMessage(`小车保存地图失败：${res?.error || "未知错误"}`);
          }
        });
      });
    }

    if (els.exportMapLocalBtn) {
      els.exportMapLocalBtn.addEventListener("click", async () => {
        if (!mapMsgCache) {
          logMessage("尚未收到 /map 地图数据，无法导出。");
          return;
        }
        const name = readSafeMapName();
        if (!name) return;
        try {
          const dataUrl = await exportGrayscalePngDataUrl();
          const pngBlob = await (await fetch(dataUrl)).blob();
          const yamlText = encodeOccupancyGridYaml(mapMsgCache.info, `${name}.png`);
          triggerDownload(`${name}.png`, pngBlob);
          triggerDownload(`${name}.yaml`, new Blob([yamlText], { type: "text/yaml;charset=utf-8" }));
          logMessage(`已导出 ROS 地图文件：${name}.yaml 与 ${name}.png（可直接导入 editor.html）`);
        } catch (err) {
          logMessage(`导出 ROS 地图失败：${err.message}`);
        }
      });
    }

    if (els.sendMapToEditorBtn) {
      els.sendMapToEditorBtn.addEventListener("click", async () => {
        if (!mapMsgCache) {
          logMessage("尚未收到 /map 地图数据，无法上传。");
          return;
        }
        const name = readSafeMapName();
        if (!name) return;
        els.sendMapToEditorBtn.disabled = true;
        const tab = root.open("", "_blank"); // opened inside the click so it is not blocked as a popup
        try {
          const dataUrl = await exportGrayscalePngDataUrl();
          const imageBase64 = dataUrl.replace(/^data:image\/png;base64,/, "");
          const yamlText = encodeOccupancyGridYaml(mapMsgCache.info, `${name}.png`);
          const res = await fetch("/api/v1/map-workspace/rasters", {
            method: "POST",
            credentials: "same-origin",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              yamlText,
              imageName: `${name}.png`,
              imageBase64,
            }),
          });
          if (res.status === 401 || res.status === 403) {
            tab?.close();
            logMessage("未检测到操作员登录会话：请先在正式门户登录，或点击「下载 ROS 地图」后在 editor.html 手动导入。");
            return;
          }
          const body = await res.json().catch(() => ({}));
          if (!res.ok) {
            throw new Error(body?.error?.message || `HTTP ${res.status}`);
          }
          logMessage(`已上传建图至地图编辑器（${name}.png），已在新标签页打开。`);
          const url = new URL("editor.html", root.location.href);
          url.searchParams.set("rasterId", body.id);
          url.searchParams.set("name", name);
          if (tab) { tab.opener = null; tab.location.href = url.href; } else root.location.assign(url.href);
        } catch (err) {
          tab?.close();
          logMessage(`发送到地图编辑器失败：${err.message}`);
        } finally {
          els.sendMapToEditorBtn.disabled = !connected;
        }
      });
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
