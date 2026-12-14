/* Live topology comes from openTCS; the pinned ROS raster is a separate background. */
const $ = (id) => document.getElementById(id);
const esc = (value) =>
  String(value ?? "").replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ],
  );
const icon = (name) =>
  `<svg class="icon" aria-hidden="true"><use href="#i-${name}"/></svg>`;
// Translation-safe "write only when changed" (see portal-i18n.js).
const setIfChanged = window.PortalI18n?.setIfChanged || ((el, prop, value) => (el[prop] !== value ? ((el[prop] = value), true) : false));
const html = (id, value) => {
  setIfChanged($(id), "innerHTML", value);
};
// Server-side alerts (gateway alert stream); empty until the gateway provides them.
let serverAlerts = [];
// Gateway order queue: tasks waiting for a busy station ({queued, recent}).
let orderQueue = { queued: [], recent: [] };
let robots = [],
  orders = [],
  layout = null,
  model = null,
  selectedRobotId = null,
  selectedObject = null;
let upstreamOnline = false,
  streamOnline = false,
  stateReceived = false,
  modelFresh = false;
let loadingModel = false,
  modelError = "",
  busy = false,
  lastStateAt = null,
  upstreamAgeSeconds = null,
  modelReadAt = null,
  bootError = "",
  receiptSnapshot = { records: [] },
  receiptView = null,
  mapReleaseView = null,
  mapReleaseScope = null,
  sceneHistoryView = null,
  sceneLibraryView = null,
  sceneLibraryScope = null,
  simulationRunView = null,
  simulationRunScope = null,
  scenarioView = null,
  replayView = null,
  scenarioScope = null,
  environmentView = null,
  environmentScope = null,
  faultView = null,
  faultScope = null,
  taskHistoryView = null,
  eventHistoryView = null,
  fleetReplayView = null,
  fleetAnalyticsView = null,
  eventsTab = "history",
  replayActive = false,
  publicationBlockReason = "",
  publicationSourceBlock = "",
  publicationStatus = null,
  connectionCapabilities = null,
  publishedSourceGeneration = 0,
  synchronizedReleaseId = null,
  synchronizingReleaseId = null,
  portalReady = false,
  lastActionError = "",
  lastActionRequestId = null;
let toastTimer,
  focusTimer,
  mapUnit = 1,
  camera = { x: -300, y: -200, w: 600, h: 400 },
  fitCamera = { ...camera },
  mapSelection = [],
  rtsVehicles = [],
  livePoses = [],
  map3d = null,
  map3dLoading = false,
  rtsIntents = new Map(),
  rtsSelectionBar = null,
  rtsMap = null;
const events = [],
  connected = () => upstreamOnline && streamOnline;
const currentRobot = () => robots.find((r) => r.id === selectedRobotId);
const validXY = (object) =>
  Number.isFinite(object?.x) && Number.isFinite(object?.y);
const pointXY = (object) => [object.x * 60, -object.y * 60];
let background = null;
let backgroundGeneration = 0;
let sceneGeometry = null;
let sceneGeometryGeneration = 0;
let map3dWallMode = "semi";
let map3dFollow = false;
let guestBackgroundRetryAt = 0;
let lastGuestOverview = false;
// Feature gates follow the capabilities the gateway declares for the active environment.
const environmentSupports = (capabilities, name) =>
  Array.isArray(capabilities?.activeEnvironment?.capabilities) &&
  capabilities.activeEnvironment.capabilities.includes(name);
const guestOverview = () => !api.authorized && api.portalSessionURL?.() &&
  api.capabilities?.environment === 'SIM' && environmentSupports(api.capabilities, 'managed_services') &&
  PortalState.route(location.hash) === 'operations' && !replayActive;
const guestObservation = () => guestOverview() ? guestMonitor?.snapshot() || {guest: true} : null;
const guestMapBackground = (state = guestObservation()) =>
  window.OverviewVideo?.observationBackground(background, state?.map) ? background : null;
const overviewMapModel = () => guestOverview() ? guestObservation()?.model || null : model;
const overviewMapBackground = () => guestOverview() ? guestMapBackground() : background;
const guestMonitor = window.OverviewVideo?.monitorGuest({
  active: () => guestOverview() && document.visibilityState !== 'hidden' ? api.scope : null,
  onChange(value) {
    if (value?.model !== lastGuestModel) {
      lastGuestModel = value?.model;
      if (value?.model) fitMap();
    }
    renderMap();
  },
});
let lastGuestModel;
const overviewVideo = window.OverviewVideo?.mount({
  elements: {
    modes: $("overviewModes"), layout: $("overviewMapLayout"), svg: $("mapSvg"),
    sidePanel: $("overviewSidePanel"), sideHost: $("overviewSideHost"), overlayHost: $("overviewOverlayHost"),
    controls: $("overviewObservation"), status: $("overviewVideoStatus"),
    access: $("overviewViewerAccess"), open: $("overviewViewerOpen"), review: $("overviewViewerReview"),
    stopReview: $("overviewViewerStopReview"), stopContext: $("overviewViewerStopContext"),
    confirm: $("overviewViewerStop"), back: $("overviewViewerBack"),
    refresh: $("overviewViewerRefresh"), prepare: $("overviewViewerPrepare"),
  },
  authorized: () => api.authorized && api.deploymentConfirmed,
  guestObservation,
  access: openAccess,
  open: () => environmentView?.openObservation(),
  review: () => environmentView?.reviewObservationClose(),
  close: () => environmentView?.closeObservation(),
  cancel: () => environmentView?.cancelObservationReview(),
  refresh: () => environmentView?.refresh(),
  observe: (value) => environmentView?.setObservationVisible(value),
  onLayoutChange: renderMap,
  toSVG: (x, y) => pointXY({x, y}),
  mapContext(state) {
    if (guestOverview()) {
      const observation = guestObservation();
      return state === observation.state && observation.model && guestMapBackground(observation) ? observation.map : null;
    }
    const publication = publicationStatus?.activePublication;
    const releaseId = state?.releaseId;
    if (!modelFresh || !releaseId || synchronizedReleaseId !== releaseId ||
        background?.source !== "published-scene" || background.releaseId !== releaseId ||
        state.activePublicationStatus !== "READY" || publication?.status !== "READY" ||
        publication.releaseId !== releaseId || publication.requestId !== state.activePublicationId ||
        !mapReleaseView?.controller.state.statusFresh) return null;
    const release = publicationStatus.releases?.find(item => item.releaseId === releaseId);
    if (!release) return null;
    return { ...release, publicationId: publication.requestId };
  },
});
let livePoseMonitor = null, guestPoseMonitor = null;
const number = (value) =>
  Number.isFinite(value) ? value.toFixed(2) : "未知";
function notify(message, error = false) {
  $("toast").textContent = message;
  $("toast").classList.toggle("error", error);
  $("toast").hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    $("toast").hidden = true;
  }, 5500);
}
function log(message, error = false) {
  events.unshift({ message, error, time: new Date() });
  if (events.length > 40) events.pop();
  html(
    "commsLog",
    events
      .map(
        (e) =>
          `<li><i class="event-dot ${e.error ? "error" : ""}"></i><time>${esc(OV.formatTime(e.time, { date: false, seconds: true }))}</time><span>${esc(e.message)}</span></li>`,
      )
      .join(""),
  );
  $("activityTabCount").textContent = events.length;
  $("activityEmpty").hidden = events.length > 0;
}
const OV = window.OperatorView;
// Live context for operator wording: place names and who is waiting for whom.
function operatorContext() {
  const overlay = window.TrafficOverlay;
  const blocking = overlay && ((robot, all) => overlay.blockingResource(robot, all, model?.blocks));
  const waiting = OV.waitingReasons(robots, blocking);
  for (const id of Object.keys(waiting)) {
    const robot = robots.find((r) => r.id === id);
    waiting[id] = overlay.status(robot, robots, orders, trafficContext())?.text || waiting[id];
  }
  return { connected: connected(), orders, robots, layout, model, waiting };
}
function placeName(id) { return OV.placeName(id, { layout, model }); }
function trafficContext() { return { model, placeName }; }
// The gateway supports station tasks and alerts when it lists their commands.
function supports(command) { return (connectionCapabilities || api.capabilities)?.commands?.includes(command) === true; }
function canOperate() { return Boolean(api.authorized && receiptSnapshot.canWrite); }
let mapPickOperator = null; // last operator state the background map picker was built for
function badge(robot) {
  const status = OV.vehicleStatus(robot, operatorContext());
  return `<span class="status-badge ${status.tone}">${esc(status.label)}</span>`;
}
function rawBadge(robot) {
  const stale = !connected() || robot.stale;
  const label = stale
    ? "Stale"
    : robot.paused
      ? "Pause requested"
      : robot.status || "未知";
  const style =
    stale || !robot.online
      ? "alert"
      : robot.status === "EXECUTING"
        ? "moving"
        : "online";
  return `<span class="status-badge ${style}">${esc(label)}</span>`;
}
let fleetFilter = "all";
function vehicleModeOf(robot) {
  if (robot?.mode && ["ACTIVE", "DRAIN", "MAINTENANCE"].includes(robot.mode)) return robot.mode;
  if (robot?.integrationLevel && robot.integrationLevel !== "TO_BE_UTILIZED") return "DRAIN";
  return "ACTIVE";
}
function vehicleModeBadge(robot) {
  const mode = vehicleModeOf(robot);
  const meta = {
    ACTIVE: ["online", "在线接单"],
    DRAIN: ["warn", "排空下线"],
    MAINTENANCE: ["alert", "维保锁定"],
  }[mode] || ["online", mode];
  return `<span class="status-badge ${meta[0]}">${esc(meta[1])}</span>`;
}
function stationGroups() {
  const groups = (connectionCapabilities || api.capabilities)?.stationGroups;
  return groups && typeof groups === "object" ? Object.entries(groups).filter(([, list]) => Array.isArray(list) && list.length) : [];
}
function renderFleet() {
  const online = connected();
  $("totalCount").textContent = stateReceived ? robots.length : "—";
  $("onlineCount").textContent = stateReceived
    ? online
      ? robots.filter((r) => r.online && !r.stale).length
      : 0
    : "—";
  $("movingCount").textContent = stateReceived
    ? online
      ? robots.filter((r) => r.status === "EXECUTING" && !r.stale).length
      : 0
    : "—";
  const context = operatorContext();
  const activeOrders = orders.filter((o) => OV.orderState(o).active).length;
  $("vehicleNavCount").textContent = robots.length;
  $("orderNavCount").textContent = activeOrders;
  $("orderNavCount").hidden = activeOrders === 0;
  $("orderNavCount").title = "进行中的任务";
  $("fleetMode").textContent = String(robots.length);
  $("connectionPill").className =
    `connection-pill ${online ? "connected" : stateReceived ? "disconnected" : ""}`;
  html(
    "connectionPill",
    `<i></i><span>${online ? "已连接" : stateReceived ? "连接中断" : "连接中"}</span>`,
  );
  $("sidebarStatus").className = `server-status ${online ? "connected" : ""}`;
  html(
    "sidebarStatus",
    `<i></i>${online ? "车队已连接" : "等待车队状态"}`,
  );
  $("staleBanner").hidden = replayActive || !stateReceived || online;
  $("footerState").textContent = online ? "实时" : "等待车队状态";
  const term = $("robotSearch").value.trim().toLowerCase(),
    visible = robots.filter((r) =>
      (r.id + " " + (r.name || "")).toLowerCase().includes(term),
    );
  html(
    "robotList",
    visible
      .map(
        (r) =>
          `<button class="robot-row ${selectedObject?.kind === "robots" && r.id === selectedObject.id ? "active" : ""}" data-robot-id="${esc(r.id)}"><span class="robot-avatar">${icon("robot")}</span><span><strong>${esc(r.id)}</strong><small>${esc(OV.vehicleStatus(r, context).label)} · ${esc(r.location ? placeName(r.location) : "位置未知")}</small></span><i class="robot-dot ${!online || !r.online || r.stale ? "alert" : ""}"></i></button>`,
      )
      .join("") ||
      `<div class="sidebar-empty">${icon(term ? "search" : "robot")}<strong>${term ? "没有匹配车辆" : "暂无车辆"}</strong><p>${term ? "请尝试其他车辆名称。" : "车辆接入后会显示在这里。"}</p></div>`,
  );
  const filteredFleet = visible.filter((r) => {
    if (fleetFilter === "online") return online && r.online && !r.stale && vehicleModeOf(r) === "ACTIVE";
    if (fleetFilter === "busy") return online && r.status === "EXECUTING" && !r.stale;
    if (fleetFilter === "attention") return !online || !r.online || r.stale || r.paused || r.status === "ERROR" || vehicleModeOf(r) !== "ACTIVE";
    return true;
  });
  html(
    "vehicleTable",
    filteredFleet
      .map(
        (r) =>
          `<tr><td><button class="table-link" data-robot-id="${esc(r.id)}">${esc(r.id)}</button></td><td>${badge(r)}</td><td>${vehicleModeBadge(r)}</td><td>${esc(r.location ? placeName(r.location) : "—")}</td><td title="${esc(OV.batterySourceText(r))}">${esc(OV.batteryText(r))}${r.batterySource === "SIMULATION_MODEL" ? '<small class="battery-source">仿真</small>' : ""}</td><td>${esc(taskText(r, context))}</td></tr>`,
      )
      .join(""),
  );
  $("vehiclesEmpty").hidden = filteredFleet.length > 0;
  html(
    "ordersTable",
    orders
      .map((o) => {
        const destinations = (o.destinations || [])
          .map((d) => d.locationName)
          .filter(Boolean)
          .join(" → ");
        const created = OV.formatTime(o.creationTime);
        const state = OV.orderState(o);
        return `<tr><td title="${esc(o.name)}">${esc(o.name)}</td><td>${esc(o.processingVehicle || o.intendedVehicle || "待分配")}</td><td>${esc(destinations || "—")}</td><td><span class="status-badge ${state.tone}" title="${esc(o.state || "")}">${esc(state.label)}</span></td><td>${esc(created)}</td></tr>`;
      })
      .join(""),
  );
  $("ordersEmpty").hidden = orders.length > 0;
  $("ordersTabCount").textContent = orders.length;
}
function taskText(robot, context) {
  const order = orders.find((o) => o.name === robot.task);
  if (!order) return robot.task ? "执行任务" : "—";
  const row = OV.orderSummary(order, context);
  return `${row.to} · ${row.state}`;
}
function destinations() {
  const available = new Set(
    (model?.stations || []).filter((s) => s.locked !== true).map((s) => s.id),
  );
  return (layout?.points || []).filter((p) => available.has(p.destination));
}
function renderControls() {
  if (canOperate() !== mapPickOperator) {
    mapPickOperator = canOperate();
    refreshMapPicker();
  }
  const unresolved = PortalState.unresolved(receiptSnapshot);
  const pendingCommand = unresolved[0]?.envelope?.command;
  const dispatchRobotId = pendingCommand?.robotId || selectedRobotId;
  const robot = robots.find(item => item.id === dispatchRobotId),
    inspectedRobot = selectedObject?.kind === "robots" ? robots.find(item => item.id === selectedObject.id) : null,
    signedIn = api.authorized,
    writable = Boolean(receiptSnapshot.canWrite) && api.portalRole !== "viewer",
    ready = connected();
  $("accessLabel").textContent = signedIn
    ? api.portalUsername
      ? `${api.portalUsername} (${api.portalRole})`
      : "已登录"
    : "登录";
  $("inspectorAccess").textContent = signedIn
    ? writable ? "已登录" : "已登录 · 只能查看"
    : "仅查看 · 登录后可操作";
  renderAccess();
  $("estopButton").disabled =
    busy || !ready || !signedIn || !writable || !robots.length;
  $("resumeButton").disabled = $("estopButton").disabled || Boolean(publicationBlockReason || publicationSourceBlock);
  $("newOrderButton").disabled = busy || !ready || !robots.length;
  const choices = destinations(),
    oldDestination = pendingCommand?.destination || $("toPoint").value;
  const stationTasks = supports("create_transport_order"), kind = $("taskKind").value;
  $("taskKindRow").hidden = !stationTasks;
  $("pickupRow").hidden = !stationTasks || kind !== "pickdrop";
  $("toPointLabel").textContent = kind === "pickdrop" && stationTasks ? "送货工位" : "目的工位";
  html(
    "dispatchRobot",
    (stationTasks ? '<option value="">自动选择空闲车辆</option>' : "") +
    (robots
      .map((r) => `<option value="${esc(r.id)}">${esc(r.id)}</option>`)
      .join("") || (stationTasks ? "" : '<option value="">没有可用车辆</option>')),
  );
  if (pendingCommand?.robotId && !robots.some(r => r.id === pendingCommand.robotId))
    $("dispatchRobot").innerHTML += `<option value="${esc(pendingCommand.robotId)}">${esc(pendingCommand.robotId)}（原请求，当前未报告）</option>`;
  $("dispatchRobot").value = dispatchRobotId || "";
  const groups = stationGroups();
  const groupOptions = groups.length
    ? `<optgroup label="工位池（自动选空闲）">${groups.map(([name, list]) => `<option value="group:${esc(name)}">工位池：${esc(name)}（${list.length} 个工位）</option>`).join("")}</optgroup>`
    : "";
  html(
    "toPoint",
    (choices
      .map(
        (p) => `<option value="${esc(p.id)}">${esc(p.name || p.id)}</option>`,
      )
      .join("") + groupOptions) || '<option value="">没有已配置可用目的站</option>',
  );
  const oldPickup = $("pickupPoint").value;
  html("pickupPoint", choices.map((p) => `<option value="${esc(p.id)}">${esc(p.name || p.id)}</option>`).join("") + groupOptions);
  const validTarget = (val) => choices.some((p) => p.id === val) || groups.some(([name]) => `group:${name}` === val);
  if (validTarget(oldPickup)) $("pickupPoint").value = oldPickup;
  if (validTarget(oldDestination))
    $("toPoint").value = oldDestination;
  else if (pendingCommand?.destination) {
    $("toPoint").innerHTML += `<option value="${esc(pendingCommand.destination)}">${esc(pendingCommand.destination)}（原请求，当前不可用）</option>`;
    $("toPoint").value = pendingCommand.destination;
  }
  $("fromPoint").textContent = robot?.location ? placeName(robot.location) : "当前位置";
  let reason = !ready
    ? "等待当前车队反馈。"
    : !signedIn
      ? "登录后可派车。"
      : !writable
        ? receiptSnapshot.writeBlockedReason || "当前账号只能查看。"
      : !robot && !(stationTasks && !dispatchRobotId)
        ? "请选择车辆。"
        : robot && (!robot.online || robot.stale)
          ? "所选车辆离线。"
          : robot?.paused
            ? "所选车辆已暂停。"
            : !modelFresh
              ? "地图还未加载，请稍候。"
              : !choices.length
                ? "当前地图没有可用工位。"
                : busy
                  ? "正在提交…"
                    : publicationBlockReason || publicationSourceBlock
                    ? publicationBlockReason || publicationSourceBlock
                    : unresolved.length
                    ? "上一次派车结果还未确认，请先在历史记录中查看。"
                    : !robot ? "由系统挑选一台空闲车辆。"
                    : kind === "pickdrop" && stationTasks ? "车辆先去取货工位，装货确认后再去送货工位，卸货确认后完成。"
                    : "车辆从当前位置出发。";
  $("dispatchHint").textContent = reason;
  $("sendOrderButton").disabled =
    busy ||
    !ready ||
    !signedIn ||
    !writable ||
    (robot ? !robot.online || robot.stale || robot.paused : !(stationTasks && !dispatchRobotId)) ||
    !modelFresh ||
    !choices.length ||
    unresolved.length > 0 ||
    Boolean(publicationBlockReason) ||
    Boolean(publicationSourceBlock) ||
    Boolean(receiptSnapshot.storageError);
  $("dispatchRobot").disabled = unresolved.length > 0 || busy;
  $("toPoint").disabled = unresolved.length > 0 || busy;
  $("cancelOrder").disabled =
    busy || !ready || !signedIn || !writable || !inspectedRobot?.task;
  $("forceCancel").disabled = busy || !signedIn || !writable || !inspectedRobot;
}
function renderInspector() {
  let object;
  if (selectedObject)
    object =
      selectedObject.kind === "robots"
        ? robots.find((r) => r.id === selectedObject.id)
        : model?.[selectedObject.kind]?.find((p) => p.id === selectedObject.id);
  $("inspectorEmpty").hidden = Boolean(object);
  $("objectDetails").hidden = !object;
  $("inspectorType").textContent = !object
    ? "未选择"
    : {
        robots: "车辆",
        points: "点位",
        paths: "路线",
        stations: "停车工位",
      }[selectedObject.kind];
  if (!object) return;
  $("selectedRobotName").textContent = selectedObject.kind === "robots" ? object.id : placeName(object.id);
  html(
    "objectIcon",
    icon(
      selectedObject.kind === "robots"
        ? "robot"
        : selectedObject.kind === "paths"
          ? "node"
          : "map",
    ),
  );
  let properties;
  if (selectedObject.kind === "robots") {
    const status = OV.vehicleStatus(object, operatorContext());
    const mode = vehicleModeOf(object);
    $("robotState").textContent = status.label;
    $("robotState").className = "status-badge " + status.tone;
    properties = [
      ["当前位置", object.location ? placeName(object.location) : "未知"],
      ["调度模式", { ACTIVE: "在线接单", DRAIN: "排空下线 (Drain)", MAINTENANCE: "维保锁定" }[mode] || mode],
      ["当前任务", taskText(object, operatorContext())],
      ["电量", object.battery == null ? "—" : `${OV.batteryText(object)}（${OV.batterySourceText(object)}）`],
    ];
    if (OV.engineeringEnabled())
      properties.push(
        ["集成级别", object.integrationLevel || "—"],
        ["坐标", validXY(object) ? `${number(object.x)}, ${number(object.y)} m` : "未知"],
        ["速度", object.velocity == null ? "未知" : `${object.velocity} m/s`],
        ["订单号", object.task || "—"],
        ["原始状态", `${object.status || "—"} / ${object.processingState || "—"}`],
      );
  } else if (selectedObject.kind === "paths") {
    $("robotState").textContent = object.locked === true ? "已封锁" : "正常通行";
    $("robotState").className = "status-badge " + (object.locked === true ? "alert" : "online");
    properties = [
      ["起点", placeName(object.source)],
      ["终点", placeName(object.target)],
      ["封锁状态", object.locked === true ? "已封锁（禁止路由）" : "开放通行"],
      [
        "长度",
        Number.isFinite(object.length)
          ? `${number(object.length)} m`
          : "未知",
      ],
      [
        "限速",
        Number.isFinite(object.maxVelocity)
          ? `${number(object.maxVelocity)} m/s`
          : "未知",
      ],
    ];
  } else {
    const lockedStation = selectedObject.kind === "stations" && object.locked === true;
    $("robotState").textContent = lockedStation ? "工位已封锁" : selectedObject.kind === "stations" ? "工位" : "点位";
    $("robotState").className = "status-badge" + (lockedStation ? " alert" : "");
    properties = [
      ["X", `${number(object.x)}${Number.isFinite(object.x) ? " m" : ""}`],
      ["Y", `${number(object.y)}${Number.isFinite(object.y) ? " m" : ""}`],
    ];
    if (selectedObject.kind === "stations") {
      properties.push(["封锁状态", lockedStation ? "已封锁（暂不可派车）" : "可用"]);
    }
    if (object.links)
      properties.splice(2, 0, [
        "关联点位",
        object.links.join(", ") || "无",
      ]);
  }
  html(
    "objectProperties",
    properties
      .map(
        ([key, value]) =>
          `<div><dt>${esc(key)}</dt><dd>${esc(value ?? "未知")}</dd></div>`,
      )
      .join(""),
  );
  const actionsBox = $("objectControlActions");
  if (actionsBox) {
    const canAct = !busy && connected() && canOperate();
    let actionHtml = "";
    if (selectedObject.kind === "paths" && supports("lock_path")) {
      const nextLocked = object.locked !== true;
      actionHtml = `<button type="button" class="button ${nextLocked ? "button-pause" : "button-primary"}" data-lock-kind="path" data-resource-id="${esc(object.id)}" data-lock-next="${nextLocked}" ${canAct ? "" : "disabled"}>${nextLocked ? "封锁通道" : "解封通道"}</button>`;
    } else if (selectedObject.kind === "stations" && supports("lock_location")) {
      const nextLocked = object.locked !== true;
      actionHtml = `<button type="button" class="button ${nextLocked ? "button-pause" : "button-primary"}" data-lock-kind="location" data-resource-id="${esc(object.id)}" data-lock-next="${nextLocked}" ${canAct ? "" : "disabled"}>${nextLocked ? "封锁工位" : "解封工位"}</button>`;
    } else if (selectedObject.kind === "robots") {
      const mode = vehicleModeOf(object);
      const btns = [];
      if (supports("set_vehicle_mode")) {
        if (mode === "ACTIVE") {
          btns.push(`<button type="button" class="button button-small" data-vehicle-mode="DRAIN" data-robot-id="${esc(object.id)}" ${canAct ? "" : "disabled"} title="当前任务完成后不再接新单">排空下线</button>`);
          btns.push(`<button type="button" class="button button-small" data-vehicle-mode="MAINTENANCE" data-robot-id="${esc(object.id)}" ${canAct ? "" : "disabled"} title="维保模式并静音该车离线告警">维保锁定</button>`);
        } else {
          btns.push(`<button type="button" class="button button-small button-primary" data-vehicle-mode="ACTIVE" data-robot-id="${esc(object.id)}" ${canAct ? "" : "disabled"}>恢复接单</button>`);
        }
      }
      if (supports("stop_charging"))
        btns.push(`<button type="button" class="button button-small" data-vda-action="stop_charging" data-robot-id="${esc(object.id)}" ${canAct ? "" : "disabled"}>停止充电</button>`);
      if (supports("request_factsheet"))
        btns.push(`<button type="button" class="button button-small" data-vda-action="request_factsheet" data-robot-id="${esc(object.id)}" ${canAct ? "" : "disabled"}>刷新规格</button>`);
      if (supports("init_position")) {
        const canInit = canAct && !object.task && object.status !== "EXECUTING" && Boolean(object.location);
        btns.push(`<button type="button" class="button button-small" data-vda-action="init_position" data-robot-id="${esc(object.id)}" ${canInit ? "" : "disabled"} title="仅车辆空闲停稳在已知点位时可用">原地重定位</button>`);
      }
      if (btns.length) actionHtml = `<div class="object-action-row">${btns.join("")}</div>`;
    }
    setIfChanged(actionsBox, "innerHTML", actionHtml);
    actionsBox.hidden = !actionHtml;
  }
  $("cancelOrder").hidden = selectedObject.kind !== "robots";
  $("forceCancel").hidden = selectedObject.kind !== "robots";
  const work = selectedObject.kind === "robots" ? object.stationWork : null;
  $("confirmStation").hidden = !work?.needsOperator;
  if (work?.needsOperator) {
    $("confirmStation").textContent = ({ pick: "取货完成", drop: "送货完成", wait: "可以继续" })[work.kind] || "确认";
    $("confirmStation").dataset.confirmRobot = object.id;
    $("confirmStation").disabled = busy || !canOperate();
  }
  const isRobot = selectedObject.kind === "robots";
  for (const id of ["manualMode", "exploreMode"]) {
    $(id).hidden = !isRobot;
    $(id).disabled = busy || !canOperate();
  }
}
function applyCamera() {
  const viewBox = `${camera.x} ${camera.y} ${camera.w} ${camera.h}`;
  $("mapSvg").setAttribute("viewBox", viewBox);
  $("mapBackgroundSvg").setAttribute("viewBox", viewBox);
  overviewVideo?.project();
  rtsMap?.renderMinimap();
}
function fitMap() {
  const displayedModel = overviewMapModel();
  const displayedBackground = overviewMapBackground();
  const objects = [
    ...(displayedModel?.points || []),
    ...(displayedModel?.stations || []),
    ...(displayedModel?.paths || []).flatMap((p) => p.controlPoints || []),
    ...(connectionCapabilities?.environment === "SIM" ? [] : robots.filter((robot) => !robot.stale)),
  ].filter(validXY);
  if (displayedBackground) {
    const { origin: [ox, oy, yaw], resolution: r, width, height } = displayedBackground;
    for (const [u, v] of [
      [0, 0],
      [width, 0],
      [0, height],
      [width, height],
    ])
      objects.push({
        x:
          ox +
          r * (u * Math.cos(yaw) - (height - v) * Math.sin(yaw)),
        y:
          oy +
          r * (u * Math.sin(yaw) + (height - v) * Math.cos(yaw)),
      });
  }
  if (!objects.length) fitCamera = { x: -300, y: -200, w: 600, h: 400 };
  else {
    const xy = objects.map(pointXY),
      xs = xy.map((p) => p[0]),
      ys = xy.map((p) => p[1]);
    const w = Math.max(160, Math.max(...xs) - Math.min(...xs)),
      h = Math.max(120, Math.max(...ys) - Math.min(...ys));
    const padX = Math.max(80, w * 0.16),
      padY = Math.max(65, h * 0.16);
    fitCamera = {
      x: (Math.min(...xs) + Math.max(...xs) - w) / 2 - padX,
      y: (Math.min(...ys) + Math.max(...ys) - h) / 2 - padY,
      w: w + 2 * padX,
      h: h + 2 * padY,
    };
  }
  camera = { ...fitCamera };
  applyCamera();
}
let lastRunOverlay = null;
function renderMap() {
  const guest = guestOverview();
  const displayedModel = overviewMapModel();
  const displayedBackground = overviewMapBackground();
  $("mapBackground").setAttribute('visibility', guest && !displayedBackground ? 'hidden' : 'visible');
  $("mapSetupButton").hidden = !!guest;
  if (guest) $("backgroundCaption").hidden = !displayedBackground;
  else if (lastGuestOverview) $("backgroundCaption").hidden = !$("backgroundCaption").textContent;
  lastGuestOverview = !!guest;
  const runState=simulationRunView?.controller.state;
  const currentRelease=runState?.status?.currentAdmission?.releaseId;
  const overlayAllowed = !guest && window.SimulationRunUI && currentRelease && modelFresh && synchronizedReleaseId===currentRelease;
  let runOverlay = "";
  if (overlayAllowed && runState?.fresh) {
    runOverlay = window.SimulationRunUI.pairMapOverlay(window.SimulationRunUI.liveRunsForRelease((runState.observedRuns.length?runState.observedRuns:[runState.run]),currentRelease),model || {},false);
    lastRunOverlay = { releaseId: currentRelease, html: runOverlay };
  } else if (overlayAllowed && runState?.refreshing && !runState.error && lastRunOverlay?.releaseId === currentRelease) {
    // The 5 s run poll clears `fresh` while its requests are in flight. Keep
    // the last drawing until the poll finishes, so the purple resource
    // markers don't blink off and on with every poll.
    runOverlay = lastRunOverlay.html;
  } else lastRunOverlay = null;
  html("rtsOverlay", runOverlay);
  const map = displayedModel || { points: [], paths: [], stations: [] },
    byId = new Map(map.points.map((p) => [p.id, p])),
    stationPoints = new Set(map.stations.flatMap((st) => st.links || []));
  if ($("mapSvg").clientWidth > 0 && $("mapSvg").clientHeight > 0)
    mapUnit = Math.max(
      fitCamera.w / $("mapSvg").clientWidth,
      fitCamera.h / $("mapSvg").clientHeight,
    );
  const unit = mapUnit,
    radius = 4 * unit,
    font = 10 * unit;
  const selected = (kind, id) =>
    selectedObject?.kind === kind && selectedObject.id === id
      ? " selected"
      : "";
  const attrs = (kind, id) =>
    guest ? '' : `class="map-item${selected(kind, id)}" data-object-kind="${kind}" data-object-id="${esc(id)}" tabindex="0" role="button" aria-label="${esc(kind.slice(0, -1) + " " + id)}"`;
  const label = (id, x, y, anchor = "start") =>
    // Site names are what the scene author typed; never machine-translate them.
    `<text class="map-label" translate="no" x="${x}" y="${y}" text-anchor="${anchor}" font-size="${font}">${esc(id)}</text>`;
  html(
    "mapPaths",
    map.paths
      .map((path) => {
        const a = byId.get(path.source),
          b = byId.get(path.target);
        if (!validXY(a) || !validXY(b)) return "";
        const start = pointXY(a),
          end = pointXY(b),
          controls = (path.controlPoints || []).filter(validXY).map(pointXY);
        let d = `M${start.join(" ")}`,
          schematic = false;
        if (path.connectionType === "BEZIER" && controls.length === 1)
          d += ` Q${controls[0].join(" ")} ${end.join(" ")}`;
        else if (path.connectionType === "BEZIER_3" && controls.length === 2)
          d += ` C${controls.map((p) => p.join(" ")).join(" ")} ${end.join(" ")}`;
        else {
          if (
            path.connectionType &&
            path.connectionType !== "DIRECT" &&
            !controls.length
          )
            schematic = true;
          d +=
            controls.map((p) => ` L${p.join(" ")}`).join("") +
            ` L${end.join(" ")}`;
        }
        return `<g ${attrs("paths", path.id)}><title>${esc(path.label || path.id)}${schematic ? " · Schematic: geometry not provided" : ""}</title><path class="path-hit" d="${d}"/><path class="map-path${path.locked ? " locked" : ""}${schematic ? " schematic" : ""}" d="${d}" ${path.maxVelocity > 0 ? 'marker-end="url(#route-arrow)"' : ""} ${path.maxReverseVelocity > 0 ? 'marker-start="url(#route-arrow)"' : ""}/></g>`;
      })
      .join(""),
  );
  html(
    "mapPoints",
    map.points
      .filter(validXY)
      .map((p) => {
        const [x, y] = pointXY(p);
        // A point that belongs to a station is named by the station label only.
        const named = stationPoints.has(p.id) ? "" : label(p.label || p.id, x + 8 * unit, y - 9 * unit);
        return `<g ${attrs("points", p.id)}><circle class="point-shape" cx="${x}" cy="${y}" r="${radius}"/>${named}</g>`;
      })
      .join(""),
  );
  html(
    "mapStations",
    map.stations
      .filter(validXY)
      .map((s) => {
        const [x, y] = pointXY(s);
        const links = (s.links || [])
          .map((id) => byId.get(id))
          .filter(validXY)
          .map((p) => {
            const [a, b] = pointXY(p);
            return `<path class="station-link" d="M${x} ${y} L${a} ${b}"/>`;
          })
          .join("");
        const linkedPoint = (s.links || [])
          .map((id) => byId.get(id))
          .find(validXY);
        const labelSide = linkedPoint && s.x < linkedPoint.x ? -1 : 1;
        return `<g ${attrs("stations", s.id)}><title>${esc(s.label || s.id)}${s.locked === true ? " · 已封锁" : ""}</title>${links}<rect class="station-shape${s.locked === true ? " locked" : ""}" x="${x - 6 * unit}" y="${y - 6 * unit}" width="${12 * unit}" height="${12 * unit}" rx="${2 * unit}"/>${label(s.label || s.id, x + labelSide * 10 * unit, y + 4 * unit, labelSide < 0 ? "end" : "start")}</g>`;
      })
      .join(""),
  );
  const hasVehicleGeometry = renderLiveVehicles();
  const hasGeometry =
    !!displayedBackground ||
    map.points.some(validXY) ||
    map.stations.some(validXY) ||
    hasVehicleGeometry;
  $("mapEmpty").hidden = hasGeometry;
  $("warehouseMap").querySelector(".map-controls").hidden = !hasGeometry;
  $("warehouseMap").querySelector(".map-compass").hidden = !hasGeometry;
  $("mapEmptyTitle").textContent =
    guest ? "等待已核实的仿真地图" : modelError && !model
      ? "运行模型不可用"
      : model
        ? "运行模型为空"
        : "等待工作区连接";
  $("mapEmptyDescription").textContent =
    guest ? "地图和车辆位置将在当前发布版本核实后显示。" : modelError && !model
      ? "运行模型读取失败，请检查连接并刷新。"
      : model
        ? connected()
          ? "服务已连接，但运行模型为空。请在地图与发布查看草稿入口；草稿保存不会发布。"
          : "The plant model is empty. 等待当前车队反馈。"
        : "等待运行模型。";
  $("modelName").textContent = displayedModel
    ? (displayedModel.name && displayedModel.name !== "unnamed" ? displayedModel.name : "Empty model") +
      (guest || modelFresh ? "" : " · stale")
    : guest ? "等待发布地图" : "Waiting for model";
  for (const [id, items] of [
    ["pointCount", map.points],
    ["pathCount", map.paths],
    ["stationCount", map.stations],
  ])
    $(id).textContent = displayedModel ? items.length : "—";
  $("setupServer").classList.toggle("complete", connected());
  $("setupModel").classList.toggle(
    "complete",
    map.points.length > 0 && modelFresh,
  );
  $("setupVehicles").classList.toggle(
    "complete",
    robots.length > 0 && connected(),
  );
  overviewVideo?.render();
}
function renderLiveVehicles() {
  const poseUI = window.LiveVehiclePoses;
  const guest = guestOverview();
  const simulation = (connectionCapabilities || api.capabilities)?.environment === "SIM";
  const caption = $("livePoseCaption");
  let vehicles, message;
  if (guest) {
    const observation = guestObservation();
    const live = poseUI?.view(guestPoseMonitor?.snapshot(), observation.model ? observation.map : null);
    vehicles = live?.vehicles || [];
    message = observation.unavailable ? poseUI?.statusText.SOURCE_UNAVAILABLE :
      observation.state && !observation.map ? poseUI?.statusText.NO_RELEASE :
      !observation.model ? poseUI?.statusText.MAP_PENDING :
      live?.message || vehicles.map((v) => `${v.id}：${v.estimateText} · ${v.truthText}`).join("；");
  } else if (simulation) {
    const backgroundMatches = background?.source !== "published-scene" || background.releaseId === synchronizedReleaseId;
    const kernelDrift = [publicationStatus, simulationRunView?.controller.state?.status].some((status) =>
      status?.currentAdmission?.releaseId === synchronizedReleaseId &&
      status.currentAdmission.blockers?.includes("SIM_KERNEL_DRIFT"));
    const releaseId = modelFresh && backgroundMatches && !synchronizingReleaseId && !kernelDrift
      ? synchronizedReleaseId : null;
    const live = poseUI?.view(livePoseMonitor?.snapshot(), releaseId);
    vehicles = api.authorized ? live?.vehicles || [] : [];
    message = api.authorized ?
      live?.message || vehicles.map((v) => `${v.id}：${v.estimateText} · ${v.truthText}`).join("；") :
      poseUI?.statusText.AUTH_REQUIRED;
  } else {
    vehicles = connected() ? robots.filter((r) => !r.stale && validXY(r)).map((r) =>
      ({ id: r.id, estimate: r, estimateText: "openTCS 报告位置" })) : [];
    message = vehicles.length ? "车辆位置来源：openTCS 报告位置。" :
      stateReceived ? "openTCS 车辆位置未提供或已过期。" : "等待车辆位置。";
  }
  caption.hidden = !message;
  setIfChanged(caption, "textContent", message || "");
  const unit = mapUnit;
  const markers = vehicles.map(({ id, estimate, truth, estimateText, truthText }) => {
    const labelPose = estimate || truth;
    if (!labelPose) return "";
    const [x, y] = pointXY(labelPose);
    const selected = mapSelection.includes(id) || selectedObject?.kind === "robots" && selectedObject.id === id ? " selected" : "";
    const orientation = estimate && Number.isFinite(estimate.yaw) ? poseUI.svgRotation(estimate.yaw) : 0;
    const estimateMarker = estimate ?
      `<circle class="vehicle-ring" cx="${x}" cy="${y}" r="${15 * unit}"/><g transform="translate(${x} ${y}) rotate(${orientation})"><rect class="vehicle-shape" x="${-8 * unit}" y="${-6 * unit}" width="${16 * unit}" height="${12 * unit}" rx="${3 * unit}"/>${simulation ? `<path class="vehicle-heading" d="M${2 * unit} ${-3 * unit} L${6 * unit} 0 L${2 * unit} ${3 * unit}"/>` : ""}</g>` : "";
    let truthMarker = "";
    if (truth) {
      const [tx, ty] = pointXY(truth);
      truthMarker = `<g transform="translate(${tx} ${ty}) rotate(${poseUI.svgRotation(truth.yaw)})"><circle class="vehicle-truth" r="${11 * unit}"/><path class="vehicle-truth" d="M${11 * unit} 0 h${5 * unit}"/></g>`;
    }
    const interaction = guest ? "" : ` data-object-kind="robots" data-object-id="${esc(id)}" tabindex="0" role="button" aria-label="车辆 ${esc(id)}"`;
    return `<g class="map-vehicle${guest ? "" : " map-item" + selected}"${interaction}><title>${esc([id, estimateText, truthText].filter(Boolean).join(" · "))}</title>${estimateMarker}${truthMarker}<text class="map-label" x="${x - 10 * unit}" y="${y + 22 * unit}" font-size="${10 * unit}">${esc(id)}</text></g>`;
  }).join("");
  livePoses = vehicles.map(({ id, estimate, truth }) => {
    const pose = estimate || truth || {};
    return { id, x: pose.x, y: pose.y, yaw: pose.yaw };
  });
  rtsVehicles = vehicles.map(({ id, estimate, truth }) => {
    const [x, y] = pointXY(estimate || truth || {});
    return { id, x, y };
  }).filter((v) => Number.isFinite(v.x) && Number.isFinite(v.y));
  renderSelectionBar();
  renderTraffic(unit, guest);
  renderMap3d();
  renderIntents(unit);
  rtsMap?.renderMinimap();
  const layer = $("robotMarkers");
  const focused = document.activeElement;
  const focusedId = focused?.parentElement === layer ? focused.dataset.objectId : null;
  if (setIfChanged(layer, "innerHTML", markers)) {
    if (focusedId) [...layer.children].find((item) => item.dataset.objectId === focusedId)?.focus();
  }
  return !!markers;
}
function render() {
  renderFleet();
  renderInspector();
  renderControls();
  renderMap();
  renderPortal();
}
function replayLinkTarget() {
  const query = new URLSearchParams(location.hash.split('?')[1]);
  const kind = query.get('kind'), id = query.get('id');
  if (['run','scenario'].includes(kind) && /^[-A-Za-z0-9_.:]{1,128}$/.test(id || ''))
    return {kind, id, at: Number(query.get('at')) || 0};
  return null;
}
function liveWorkbenchVisible(route) {
  return route === 'simulation' && !replayActive && !replayLinkTarget();
}
function syncObservationRoute(route) {
  const workbench = liveWorkbenchVisible(route);
  if (!workbench) environmentView?.setVisible(false);
  faultView?.setVisible(workbench && $("simFaultPanel").open);
  overviewVideo?.setActive(route === 'operations' && !replayActive);
  overviewVideo?.refreshObservation();
  if (!!guestOverview() !== lastGuestOverview) renderMap();
  if (workbench) environmentView?.setVisible(true);
}
// Home: exceptions an operator must act on, and the task queue.
function renderHome(engineeringItems) {
  const context = operatorContext();
  const retired = publicationStatus?.activePublication?.status === "RETIRED";
  let items = OV.exceptions({
    received: stateReceived, connected: connected(), robots, orders, waiting: context.waiting,
    alerts: serverAlerts, alertsSupported: supports("acknowledge_alert"), unresolved: PortalState.unresolved(receiptSnapshot).length,
    storageError: receiptSnapshot.storageError, loadError: bootError,
    notReady: retired ? "仿真已停用，车辆暂不能接任务" : publicationBlockReason || publicationSourceBlock ? "地图版本未就绪，暂不能派车" : "",
    context,
  });
  if (lastActionError) items.unshift({ level: "alert", text: "操作未完成：" + lastActionError, route: "events" });
  // Signed in but not allowed to operate: the operator needs to know why.
  if (api.authorized && receiptSnapshot.writeBlockedReason) items.push({ level: "warn", text: "只能查看：" + receiptSnapshot.writeBlockedReason, route: "events" });
  if (OV.engineeringEnabled())
    items = items.concat(engineeringItems.map((i) => ({ level: i.kind === "error" ? "alert" : "warn", engineering: true, text: i.text, route: i.route })));
  window.HomePanels?.render({ items, queue: OV.taskQueue(orders, context, { queue: orderQueue }), formatTime: (t) => OV.formatTime(t), canOperate: canOperate() });
  $("alertsCount").textContent = stateReceived ? items.filter((i) => !i.acknowledged).length : "—";
  maybeChimeAlerts(items);
}
let alertSoundEnabled = false;
const seenCriticalAlerts = new Set();
function maybeChimeAlerts(items) {
  const activeCrit = (items || []).filter((i) => i.level === "alert" && !i.acknowledged);
  const fresh = activeCrit.some((i) => i.id && !seenCriticalAlerts.has(i.id));
  for (const i of activeCrit) if (i.id) seenCriticalAlerts.add(i.id);
  if (!alertSoundEnabled || !fresh) return;
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = "sine";
    osc.frequency.value = 880;
    gain.gain.value = 0.08;
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.18);
  } catch (_) {}
}
$("alertSoundToggle")?.addEventListener("click", () => {
  alertSoundEnabled = !alertSoundEnabled;
  const btn = $("alertSoundToggle");
  btn.setAttribute("aria-pressed", String(alertSoundEnabled));
  btn.textContent = alertSoundEnabled ? "告警响铃" : "告警静音";
});
function renderPortal() {
  const historyRoute=PortalState.route(location.hash);
  taskHistoryView?.setVisible(historyRoute==='missions'&&!replayActive);
  eventHistoryView?.setVisible(historyRoute==='events'&&eventsTab==='history'&&!replayActive);
  fleetReplayView?.setVisible(historyRoute==='events'&&eventsTab==='blackbox'&&!replayActive);
  fleetAnalyticsView?.setVisible(historyRoute==='events'&&eventsTab==='analytics'&&!replayActive);
  $("sidebarFleet").hidden=replayActive;
  $("sidebarModelTree").hidden=replayActive;
  $("portalContext").hidden=replayActive;
  $("replayContextNote").hidden=!replayActive;
  $("simulationEnvironmentView").hidden=replayActive;
  $("staleBanner").hidden=replayActive||!stateReceived||connected();
  const caps = connectionCapabilities || api.capabilities;
  $("overviewModes").hidden = !(caps?.environment === "SIM" && environmentSupports(caps, "managed_services"));
  const simDisabled = publicationStatus?.enabled === false || simulationRunView?.controller?.state?.status?.enabled === false || Boolean(caps?.environment && caps.environment !== "SIM");
  if (simDisabled) {
    $("simFaultTab").hidden = true;
    if ($("simulationLiveBoard").dataset.simTab === "fault") setSimTab("single");
  }
  $("rtsWorkspace").dataset.rtsCompact = String(Boolean(simDisabled || !api.authorized));
  sceneHistoryView?.setVisible(PortalState.route(location.hash)==='maps'&&!replayActive&&$("sceneHistoryPanel").open);
  sceneLibraryView?.setVisible(PortalState.route(location.hash)==='maps'&&!replayActive);
  syncObservationRoute(historyRoute);
  overviewVideo?.render();
  const envLabel = document.querySelector('.environment-label');
  if(replayActive){
    if (envLabel) { envLabel.textContent='历史复盘 / 非实时'; envLabel.hidden=false; }
    $("headerView").textContent=$("viewTitle").textContent='运行复盘';
    $("viewDescription").textContent='查看已记录作业的过程与处理结果。';
    $("connectionPill").className='connection-pill historical';
    html("connectionPill",'<i></i><span>历史记录视图 · 非实时</span>');
    $("attentionPanel").hidden=true;
    return;
  }
  let items = PortalState.attention({ received: stateReceived, connected: connected(),
    modelFresh, modelError, bootError, robots, stationCount: model?.stations?.length || 0,
    snapshot: receiptSnapshot });
  if (lastActionError) items.unshift({ kind: "error", text: "操作未完成：" + lastActionError, route: "events" });
  const retired=publicationStatus?.activePublication?.status==='RETIRED';
  if(retired){items=items.filter(item=>!item.text.startsWith('车辆 '));items.unshift({text:'仿真版本已停用，虚拟车辆当前不可接单。需要验证时准备服务并发布场景。',route:'simulation'});}
  if (publicationBlockReason&&!retired) items.unshift({ kind:"error",text:publicationBlockReason,route:"maps" });
  if (publicationSourceBlock) items.unshift({ text:publicationSourceBlock,route:"maps" });
  if (receiptSnapshot.writeBlockedReason && (!guestOverview() || receiptSnapshot.storageError || !receiptSnapshot.deploymentConfirmed))
    items.unshift({ text: "当前仅可查询：" + receiptSnapshot.writeBlockedReason, route: "events" });
  $("attentionPanel").hidden = false;
  renderHome(items);
  const admittedRelease=publicationStatus?.currentAdmission?.ready===true ? publicationStatus.currentAdmission.releaseId : null;
  $("portalModelState").textContent = modelFresh ? `模型：${model?.name || "未命名"} · ${Math.floor((Date.now() - modelReadAt) / 1000)} 秒前读取${admittedRelease?"":"（发布版本未提供）"}` : modelError ? "模型：读取失败 / 不新鲜" : "模型：等待读取";
  if (admittedRelease) {
    $("portalModelState").textContent += ` · 当前准入版本 ${admittedRelease.slice(0,12)}…`;
    $("portalModelState").title=admittedRelease;
  }
  if (connectionCapabilities?.environment==="SIM") {
    const activeProfile=publicationStatus?.releases?.find(r=>r.releaseId===admittedRelease)?.profileId;
    $("portalOriginState").textContent=`来源：隔离仿真 SIM · ${connectionCapabilities.targetId || "目标未提供"} · ${activeProfile || connectionCapabilities.profileId || "能力配置未提供"}`;
    const environmentLabel=connectionCapabilities.activeEnvironment?.label;
    if (envLabel) { envLabel.textContent="仿真"; envLabel.title=environmentLabel||"仿真环境"; envLabel.hidden=false; }
  } else if (connectionCapabilities?.environment==="REAL") {
    if (envLabel) { envLabel.textContent="实车"; envLabel.title=connectionCapabilities.activeEnvironment?.label||"实车环境"; envLabel.hidden=false; }
  } else if (envLabel) {
    envLabel.textContent=""; envLabel.hidden=true;
  }
  $("portalSessionState").textContent = api.authorized
    ? receiptSnapshot.canWrite ? "操作员已登录 · 可提交操作" : "操作员已登录 · 当前仅可查询"
    : api.portalRole === "automation" ? "自动化身份 · 当前仅可查看" : "仅查看 · 操作员未登录";
  const age = Number.isFinite(upstreamAgeSeconds) && lastStateAt ? upstreamAgeSeconds + (Date.now() - lastStateAt) / 1000 : null;
  $("portalSourceAge").textContent = `openTCS 快照年龄：${age == null ? "未知" : age.toFixed(1) + " 秒"} · 本页接收：${lastStateAt ? Math.floor((Date.now() - lastStateAt) / 1000) + " 秒前" : "尚未收到"}`;
}
const api = new FleetAPI(
  (state) => {
    const first = !stateReceived;
    stateReceived = true;
    robots = state.robots || [];
    orders = state.orders || [];
    if (Array.isArray(state.alerts)) serverAlerts = state.alerts;
    if (state.queue && Array.isArray(state.queue.queued)) orderQueue = state.queue;
    upstreamOnline = Boolean(state.upstreamOnline);
    upstreamAgeSeconds = Number.isFinite(state.upstreamAgeSeconds) ? state.upstreamAgeSeconds : null;
    lastStateAt = Date.now();
    if (selectedRobotId !== "" && !robots.some((r) => r.id === selectedRobotId))
      selectedRobotId = robots[0]?.id || null;
    if (
      selectedObject?.kind === "robots" &&
      !robots.some((r) => r.id === selectedObject.id)
    )
      selectedObject = null;
    if (first && robots.length) fitMap();
    render();
  },
  (online) => {
    if (streamOnline !== online) {
      log(
        online
          ? "Live fleet connection established."
          : "Live feedback interrupted. Waiting to reconnect.",
        !online,
      );
    }
    streamOnline = online;
    render();
  },
  (snapshot) => {
    const authorizedBefore = receiptSnapshot.authorized;
    receiptSnapshot = snapshot;
    if (lastActionRequestId && snapshot.records.some(record => record.envelope.requestId === lastActionRequestId && record.status === "ACCEPTED")) {
      lastActionError = "";
      lastActionRequestId = null;
    }
    if (portalReady) {
      connectionCapabilities=api.capabilities || connectionCapabilities;
      initializeServerHistory();
      taskHistoryView?.authorizationChanged();
      eventHistoryView?.authorizationChanged();
      if (PortalState.route(location.hash) === "events" && eventsTab === "blackbox") fleetReplayView?.refresh();
      if (PortalState.route(location.hash) === "events" && eventsTab === "analytics") fleetAnalyticsView?.refresh();
      initializeEnvironment();
      initializeFaults();
      if ($("simFaultPanel").open && liveWorkbenchVisible(PortalState.route(location.hash))) faultView?.refresh();
      initializeSceneHistory();
      sceneHistoryView?.authorizationChanged();
      initializeSceneLibrary();
      initializeMapPublishing();
      initializeSimulationRuns();

      initializeScenarioBoard();
      renderControls();
      renderPortal();
      receiptView?.render();
      mapReleaseView?.authorizationChanged();
      simulationRunView?.authorizationChanged();
      scenarioView?.authorizationChanged();
      environmentView?.authorizationChanged();
      sceneLibraryView?.authorizationChanged();
      if (snapshot.authorized && !authorizedBefore) queueMicrotask(restoreReplayLink);
    }
  },
);
window.fleetPortalApi = api;
receiptSnapshot = api.receiptSnapshot?.() || receiptSnapshot;
receiptView = window.CommandReceipts?.mount($("receiptView"), api) || null;
portalReady = true;
function initializeServerHistory(){
  if(!window.ServerHistoryUI||!receiptSnapshot.deploymentConfirmed)return;
  if(!taskHistoryView)taskHistoryView=window.ServerHistoryUI.mount($("serverTasksHistory"),api,{kind:'tasks',onReplay:openReplay,vehicles:()=>robots.map(r=>r.id)});
  if(!eventHistoryView)eventHistoryView=window.ServerHistoryUI.mount($("serverEventsHistory"),api,{kind:'events',vehicles:()=>robots.map(r=>r.id),onReplay:openReplay,onTask(target){setView('missions');taskHistoryView.controller.submit({q:target.q});}});
}
initializeServerHistory();
function setEventsTab(tab) {
  eventsTab = tab === "blackbox" ? "blackbox" : tab === "analytics" ? "analytics" : "history";
  $("receiptWorkspace").dataset.eventsTab = eventsTab;
  for (const button of document.querySelectorAll("[data-events-tab]"))
    button.setAttribute("aria-selected", String(button.dataset.eventsTab === eventsTab));
  const onEvents = PortalState.route(location.hash) === "events" && !replayActive;
  $("serverEventsHistory").hidden = !onEvents || eventsTab !== "history";
  $("fleetBlackboxView").hidden = !onEvents || eventsTab !== "blackbox";
  $("fleetAnalyticsView").hidden = !onEvents || eventsTab !== "analytics";
  eventHistoryView?.setVisible(onEvents && eventsTab === "history");
  if (eventsTab === "blackbox" && !fleetReplayView && window.FleetReplayUI) {
    fleetReplayView = window.FleetReplayUI.mount($("fleetBlackboxView"), api);
  }
  if (eventsTab === "analytics" && !fleetAnalyticsView && window.FleetAnalyticsUI) {
    fleetAnalyticsView = window.FleetAnalyticsUI.mount($("fleetAnalyticsView"), api);
  }
  fleetReplayView?.setVisible(onEvents && eventsTab === "blackbox");
  fleetAnalyticsView?.setVisible(onEvents && eventsTab === "analytics");
}
for (const button of document.querySelectorAll("[data-events-tab]"))
  button.addEventListener("click", () => setEventsTab(button.dataset.eventsTab));
function initializeEnvironment(){
  if(!window.SimEnvironmentUI||!receiptSnapshot.deploymentConfirmed||environmentScope===receiptSnapshot.scope)return;
  environmentView?.destroy();environmentScope=receiptSnapshot.scope;
  const viewerPanel=$("simulationViewerPanel");
  environmentView=window.SimEnvironmentUI.mount($("simulationEnvironmentView"),api,{
    initialVisible: liveWorkbenchVisible(PortalState.route(location.hash)),
    viewerContainer:$("simulationViewerHost"),
    onViewerChange(open){viewerPanel.hidden=!open;$("simulationDemoGrid").classList.toggle("has-viewer",open);},
    onViewerReveal(){viewerPanel.scrollIntoView?.({block:"start"});},
    onObservationChange(value){overviewVideo?.setObservation(value);},
  });
  overviewVideo?.refreshObservation();
}
initializeEnvironment();
// Per-robot SIM fault panel; polls only while its panel is open on the live workbench.
function setMapsTab(tab) {
  const next = ["scenes", "history", "publishing"].includes(tab) ? tab : "scenes";
  $("mapsWorkspace").dataset.mapsTab = next;
  for (const button of document.querySelectorAll("[data-maps-tab]"))
    button.setAttribute("aria-selected", String(button.dataset.mapsTab === next));
  if (next === "history") {
    $("sceneHistoryPanel").open = true;
    sceneHistoryView?.setVisible(PortalState.route(location.hash) === "maps" && !replayActive);
  } else {
    sceneHistoryView?.setVisible(false);
  }
  if (next === "publishing") {
    const adv = document.querySelector(".advanced-publishing");
    if (adv) adv.open = true;
  }
}
function setSimTab(tab) {
  const next = ["single", "scenario", "fault"].includes(tab) ? tab : "single";
  $("simulationLiveBoard").dataset.simTab = next;
  for (const button of document.querySelectorAll("[data-sim-tab]"))
    button.setAttribute("aria-selected", String(button.dataset.simTab === next));
  if (next === "single") $("singleTaskPanel").open = true;
  if (next === "scenario") $("scenarioAdvancedPanel").open = true;
  if (next === "fault") $("simFaultPanel").open = true;
  faultView?.setVisible(next === "fault" && $("simFaultPanel").open && liveWorkbenchVisible(PortalState.route(location.hash)));
}
for (const button of document.querySelectorAll("[data-maps-tab]"))
  button.addEventListener("click", () => setMapsTab(button.dataset.mapsTab));
for (const button of document.querySelectorAll("[data-sim-tab]"))
  button.addEventListener("click", () => setSimTab(button.dataset.simTab));
function initializeFaults(){
  if(!window.SimFaultUI||!receiptSnapshot.deploymentConfirmed||faultScope===receiptSnapshot.scope)return;
  faultView?.destroy();faultScope=receiptSnapshot.scope;
  const panel=$("simFaultPanel");
  faultView=window.SimFaultUI.mount($("simFaultView"),api,{
    initialVisible: panel.open&&liveWorkbenchVisible(PortalState.route(location.hash)),
    onSupportChange(supported){panel.hidden=!supported;$("simFaultTab").hidden=!supported;if(!supported&&$("simulationLiveBoard").dataset.simTab==="fault")setSimTab("single");},
  });
}
initializeFaults();
$("simFaultPanel").addEventListener('toggle',()=>faultView?.setVisible($("simFaultPanel").open&&liveWorkbenchVisible(PortalState.route(location.hash))));
function initializeSceneHistory(){
  if(!window.SceneHistoryUI||!receiptSnapshot.deploymentConfirmed||sceneHistoryView)return;
  sceneHistoryView=window.SceneHistoryUI.mount($("sceneHistoryView"),api,{previewSVG:window.SceneLibraryUI?.previewSVG,onReplay:openReplay,onTasks(target){setView('missions');taskHistoryView?.controller.submit({q:target.q});}});
}
initializeSceneHistory();
$("sceneHistoryPanel").addEventListener('toggle',()=>sceneHistoryView?.setVisible(PortalState.route(location.hash)==='maps'&&!replayActive&&$("sceneHistoryPanel").open));
function initializeSceneLibrary(){
  if(!window.SceneLibraryUI||!receiptSnapshot.deploymentConfirmed||sceneLibraryScope===receiptSnapshot.scope)return;
  sceneLibraryView?.destroy();sceneLibraryScope=receiptSnapshot.scope;
  sceneLibraryView=window.SceneLibraryUI.mount($("sceneLibraryView"),api,{onSelectScene:id=>sceneHistoryView?.selectScene(id),onOpenHistory(){setMapsTab("history");$("sceneHistoryPanel").scrollIntoView?.({block:'start',behavior:'smooth'});}});
}
initializeSceneLibrary();
function initializeMapPublishing() {
  if (!window.MapReleaseUI || !receiptSnapshot.deploymentConfirmed || mapReleaseScope===receiptSnapshot.scope) return;
  if (mapReleaseView?.controller.state.busy) {publicationSourceBlock="发布操作进行中，不能切换连接身份。";return;}
  mapReleaseView?.destroy();
  mapReleaseScope=receiptSnapshot.scope;
  publicationStatus=null;publicationBlockReason="";publicationSourceBlock="";
  mapReleaseView = window.MapReleaseUI.mount($("mapReleaseView"), api, {
  summaries: [$("fleetReleaseSummary"), $("simulationReleaseSummary")],
  onState(state) {
    clearInactiveSceneBackground(state.status,state.statusFresh);
    publicationStatus=state.status;
    publicationBlockReason = PortalState.publicationBlock(state);
    if (state.statusFresh) synchronizePublishedMap(state.status);
    renderControls();
    renderPortal();
    renderLiveVehicles();
    restoreReplayLink();
  },
  }) || null;
}
initializeMapPublishing();
function initializeSimulationRuns() {
  if (!window.SimulationRunUI || !receiptSnapshot.deploymentConfirmed || simulationRunScope===receiptSnapshot.scope) return;
  if (simulationRunView?.controller.state.busy) return;
  simulationRunView?.destroy();
  simulationRunScope=receiptSnapshot.scope;
  simulationRunView=window.SimulationRunUI.mount($("simulationRunView"),api,{operations:$("rtsRunView"),onReplay:openReplay,onState(state){
    clearInactiveSceneBackground(state.status,state.fresh);
    if (state.fresh) synchronizePublishedMap(state.status);
    renderMap();scenarioView?.render();
  }});
}
initializeSimulationRuns();
function openReplay(target) {
  if(!replayView)return;
  const params=new URLSearchParams({kind:target.kind,id:target.id});
  history.replaceState(null,'','#/simulation?'+params);
  setView('simulation',false);
  replayView.open(target);
}
function initializeScenarioBoard() {
  if(!window.ScenarioUI||!window.ReplayUI||!receiptSnapshot.deploymentConfirmed||scenarioScope===receiptSnapshot.scope)return;
  if(scenarioView?.controller.state.busy)return;
  scenarioView?.destroy();replayView?.destroy();replayActive=false;$("simulationLiveBoard").hidden=false;$("liveWorkspaceActions").hidden=false;scenarioScope=receiptSnapshot.scope;
  replayView=window.ReplayUI.mount($("replayView"),{loadReplay:async(target,options)=>{const data=await window.ReplayUI.loadReplay(api,target,options);return data;},onPosition(time){if(replayActive){const u=new URLSearchParams(location.hash.split('?')[1]);u.set('at',time.toFixed(1));history.replaceState(null,'','#/simulation?'+u);}},onOpen(){replayActive=true;simulationRunView?.setReadPaused?.(true);scenarioView?.setReadPaused?.(true);$("simulationLiveBoard").hidden=true;$("liveWorkspaceActions").hidden=true;renderPortal();},onClose(){if(location.hash.startsWith('#/simulation?'))history.replaceState(null,'','#/simulation');replayActive=false;simulationRunView?.setReadPaused?.(false);scenarioView?.setReadPaused?.(false);$("simulationLiveBoard").hidden=false;$("liveWorkspaceActions").hidden=false;setView(PortalState.route(location.hash),false);render();}});
  queueMicrotask(restoreReplayLink);
  scenarioView=window.ScenarioUI.mount($("scenarioView"),api,{onReplay:openReplay,getRuns:()=>simulationRunView?.controller.state.observedRuns||[],onRun(id){setSimTab("single");simulationRunView?.controller.act(async()=>{await simulationRunView.controller.inspect(id);$("simulationRunView").focus?.({preventScroll:true});$("simulationRunView").scrollIntoView?.({block:"start",behavior:"auto"});}).catch(()=>{});}});
}
initializeScenarioBoard();
$("backToScenarioBoard").addEventListener("click",()=>{setSimTab("scenario");$("scenarioView").focus?.({preventScroll:true});$("scenarioView").scrollIntoView?.({block:"start",behavior:"auto"});});
function synchronizePublishedMap(status) {
  const admission = status?.currentAdmission;
  const releaseId = admission?.releaseId;
  const published = status?.activePublication;
  const current = admission?.ready === true ||
    (published?.status === "READY" && published.releaseId === releaseId &&
      !admission?.blockers?.includes("SIM_KERNEL_DRIFT"));
  if (current && releaseId && releaseId !== synchronizedReleaseId && releaseId !== synchronizingReleaseId)
    refreshPublishedSources(releaseId);
}
async function refreshPublishedSources(releaseId) {
  const generation=++publishedSourceGeneration;
  synchronizingReleaseId=releaseId;
  publicationSourceBlock="版本已核验，正在刷新运行模型与导航目的站。";
  try {
    const next=await api.request("layout");
    if(!Array.isArray(next.points)) throw Error("目的站配置响应无效");
    if(generation!==publishedSourceGeneration) return;
    if(loadingModel) throw Error("等待当前模型读取完成，请稍后再核对发布版本");
    layout=next;
    await loadModel();
    if(generation!==publishedSourceGeneration)return;
    await loadBackground();
    if (!$("map3d").hidden) await loadSceneGeometry();
    if(!modelFresh) throw Error("运行模型尚未读取成功");
    synchronizedReleaseId=releaseId;
    publicationSourceBlock="";
  } catch(error) {
    if(generation===publishedSourceGeneration) publicationSourceBlock="发布版本已更新，但导航目的站或模型读取失败："+error.message;
  } finally {
    if(generation===publishedSourceGeneration) synchronizingReleaseId=null;
    renderControls(); renderPortal(); renderMap();
  }
}
function syncProtectedPlaceNames() {
  window.PortalI18n?.setProtectedTerms?.([
    ...(layout?.points || []).map((p) => p.name),
    ...(model?.points || []).flatMap((p) => [p.label, p.name]),
    ...(model?.stations || []).flatMap((s) => [s.label, s.name]),
  ]);
}
async function loadModel(report = false) {
  if (loadingModel) return;
  loadingModel = true;
  $("refreshModel").disabled = true;
  try {
    const next = await api.model();
    if (
      !Array.isArray(next.points) ||
      !Array.isArray(next.paths) ||
      !Array.isArray(next.stations)
    )
      throw new Error("Invalid plant model response");
    const changed = JSON.stringify(model) !== JSON.stringify(next);
    model = next;
    syncProtectedPlaceNames();
    modelFresh = true;
    modelReadAt = Date.now();
    modelError = "";
    if (changed) fitMap();
    if (report) {
      log("Plant model refreshed.");
      notify("Plant model refreshed.");
    }
  } catch (error) {
    modelFresh = false;
    const rawMsg = String(error.message || "");
    const cleanMsg = /openTCS unavailable/i.test(rawMsg)
      ? "调度内核暂不可达（openTCS 未响应）"
      : rawMsg;
    if (modelError !== cleanMsg)
      log("运行模型不可用. " + cleanMsg, true);
    modelError = cleanMsg;
    if (report) notify("Unable to refresh the plant model.", true);
  } finally {
    loadingModel = false;
    $("refreshModel").disabled = false;
    render();
  }
}
function setView(view, updateHash = true) {
  const aliases = { overview: "operations", vehicles: "fleet", orders: "missions", activity: "events" };
  const route = PortalState.route("#/" + (aliases[view] || view));
  if (updateHash && location.hash !== "#/" + route) {
    location.hash = "/" + route;
    return;
  }
  const copy = {
    operations: ["运行总览", "地图、异常和任务队列。"],
    fleet: ["车辆", "每台车的当前状态、位置和电量。"],
    missions: ["任务", "进行中和已完成的任务。"],
    events: ["历史记录", "按车辆和时间查看发生过的事件。"],
    maps: ["地图与发布", "编辑地图并发布到仿真。"],
    simulation: ["仿真工作台", "启动仿真、注入故障、回放运行。"],
  };
  if (OV.ENGINEERING_ROUTES.has(route) && !OV.engineeringEnabled()) OV.setEngineering(true);
  view = {operations:"overview", fleet:"vehicles", missions:"orders", events:"activity", maps:"maps", simulation:"simulation"}[route];
  $("workspace").dataset.view = view;
  $("workspace").dataset.route = route;
  $("headerView").textContent = $("viewTitle").textContent = copy[route][0];
  document.title = "AGV 车队 · " + copy[route][0];
  $("viewDescription").textContent = copy[route][1];
  document.querySelectorAll(".nav-item[data-view]").forEach((button) => {
    button.classList.toggle("active", button.dataset.view === route);
    if (button.dataset.view === route)
      button.setAttribute("aria-current", "page");
    else button.removeAttribute("aria-current");
  });
  if (view === "orders" || view === "activity") setDataTab(view);
  const vehiclesPanel = document.querySelector(".vehicles-panel");
  if (vehiclesPanel) vehiclesPanel.hidden = route !== "fleet";
  if (route === "fleet") renderModulesPanel();
  $("mapsWorkspace").hidden = route !== "maps";
  if(route!=="simulation"&&replayActive)replayView?.close();
  $("simulationWorkspace").hidden = route !== "simulation";
  $("rtsWorkspace").hidden = route !== "operations";
  $("receiptWorkspace").hidden = !["missions", "events"].includes(route);
  if (route === "missions") setInspectorTab("dispatch");
  receiptView?.render();
  $("serverTasksHistory").hidden=route!=='missions';
  $("eventsWorkbenchTabs").hidden=route!=='events';
  $("serverEventsHistory").hidden=route!=='events'||eventsTab!=='history';
  $("fleetBlackboxView").hidden=route!=='events'||eventsTab!=='blackbox';
  $("fleetAnalyticsView").hidden=route!=='events'||eventsTab!=='analytics';
  taskHistoryView?.setVisible(route==='missions'&&!replayActive);
  eventHistoryView?.setVisible(route==='events'&&eventsTab==='history'&&!replayActive);
  fleetReplayView?.setVisible(route==='events'&&eventsTab==='blackbox'&&!replayActive);
  fleetAnalyticsView?.setVisible(route==='events'&&eventsTab==='analytics'&&!replayActive);
  sceneHistoryView?.setVisible(route==='maps'&&!replayActive&&$("sceneHistoryPanel").open);
  sceneLibraryView?.setVisible(route==='maps'&&!replayActive);
  syncObservationRoute(route);
  if (view === "overview") renderMap();
}
function setDataTab(tab) {
  const activity = tab === "activity";
  $("ordersContent").hidden = activity;
  $("activityContent").hidden = !activity;
  $("ordersTab").setAttribute("aria-selected", String(!activity));
  $("activityTab").setAttribute("aria-selected", String(activity));
}
function setInspectorTab(tab) {
  const dispatch = tab === "dispatch";
  $("dispatchContent").hidden = !dispatch;
  $("detailsContent").hidden = dispatch;
  $("dispatchTab").setAttribute("aria-selected", String(dispatch));
  $("detailsTab").setAttribute("aria-selected", String(!dispatch));
}
function selectObject(kind, id) {
  selectedObject = { kind, id };
  if (kind === "robots") selectedRobotId = id;
  if (!(kind==="robots"&&PortalState.route(location.hash)==="missions"&&$("dispatchTab").getAttribute("aria-selected")==="true")) setInspectorTab("details");
  render();
  openObjectDrawer();
}
function renderAccess() {
  $("accessCredentials").hidden = api.authorized;
  $("controlKey").disabled = api.authorized;
  $("saveAccess").hidden = api.authorized;
  $("clearAccess").hidden = !(api.authorized || api.portalRole || api.logoutPending);
  const capabilities = connectionCapabilities || api.capabilities;
  $("accessGuestObservation").hidden = api.authorized || !api.portalSessionURL?.() || capabilities?.environment !== "SIM" ||
    !capabilities.targetId;
  $("accessStatus").textContent = api.authorized
    ? receiptSnapshot.canWrite ? "操作员已登录，可在符合操作条件时提交请求。" : receiptSnapshot.writeBlockedReason || "已登录，当前仅可查询。"
    : api.portalRole === "automation" ? "当前使用自动化凭据。请使用操作员密钥登录。"
    : "当前可查看公开状态。操作员登录后可查看受限资料并提交操作。";
}
function accessError(error) {
  return error.code === "PORTAL_SESSION_HTTP" || error.code === "PORTAL_SESSION_UNAVAILABLE" || error.code === "INVALID_PORTAL_SESSION"
    ? error.message : error.status === 401 || error.status === 403 ? "操作密钥无效或没有操作员权限。" : "登录暂不可用，请稍后重试。";
}
function openAccess() {
  $("accessError").hidden = true;
  $("controlKey").value = "";
  $("accessDialog").showModal();
}
async function action(callback) {
  if (busy) return;
  busy = true;
  renderControls();
  try {
    await callback();
    lastActionError = "";
    lastActionRequestId = null;
  } catch (error) {
    lastActionError = error.message;
    lastActionRequestId = error.requestId || null;
    log(error.message, true);
    notify(error.message, true);
  } finally {
    busy = false;
    renderControls();
    renderPortal();
  }
}
for (const id of ["robotList", "vehicleTable"])
  $(id).addEventListener("click", (event) => {
    const row = event.target.closest("[data-robot-id]");
    if (row) selectObject("robots", row.dataset.robotId);
  });
$("mapSvg").addEventListener("click", (event) => {
  const item = event.target.closest("[data-object-id]");
  if (item) selectObject(item.dataset.objectKind, item.dataset.objectId);
});
$("mapSvg").addEventListener("keydown", (event) => {
  if (event.key === "Enter" || event.key === " ") {
    const item = event.target.closest("[data-object-id]");
    if (item) {
      event.preventDefault();
      selectObject(item.dataset.objectKind, item.dataset.objectId);
    }
  }
});
$("robotSearch").addEventListener("input", renderFleet);
$("dispatchRobot").addEventListener("change", (event) => {
  selectedRobotId = event.target.value;
  if (selectedRobotId) selectedObject = { kind: "robots", id: selectedRobotId };
  render();
});
for (const button of document.querySelectorAll(".nav-item[data-view]"))
  button.addEventListener("click", () => setView(button.dataset.view));
$("ordersTab").addEventListener("click", () => setDataTab("orders"));
$("activityTab").addEventListener("click", () => setDataTab("activity"));
$("detailsTab").addEventListener("click", () => setInspectorTab("details"));
$("dispatchTab").addEventListener("click", () => setInspectorTab("dispatch"));
$("accessButton").addEventListener("click", openAccess);
OV.setEngineering(OV.engineeringEnabled());
$("engineeringToggle").addEventListener("click", () => {
  const enabled = OV.setEngineering(!OV.engineeringEnabled());
  if (!enabled && OV.ENGINEERING_ROUTES.has(PortalState.route(location.hash))) setView("operations");
  else render();
});
$("inspectorAccessButton").addEventListener("click", openAccess);
$("mapSetupButton").addEventListener("click", () =>
  $("setupDialog").showModal(),
);
for (const button of document.querySelectorAll("[data-close-dialog]"))
  button.addEventListener("click", () => button.closest("dialog").close());
let accessLoginMode = "key";
function setAccessLoginMode(mode) {
  accessLoginMode = mode === "account" ? "account" : "key";
  const keyTab = $("accessModeKey"), accTab = $("accessModeAccount");
  const keyBox = $("accessKeyFields"), accBox = $("accessAccountFields");
  if (keyTab) keyTab.setAttribute("aria-selected", String(accessLoginMode === "key"));
  if (accTab) accTab.setAttribute("aria-selected", String(accessLoginMode === "account"));
  if (keyBox) keyBox.hidden = accessLoginMode !== "key";
  if (accBox) accBox.hidden = accessLoginMode !== "account";
  if ($("controlKey")) $("controlKey").required = accessLoginMode === "key";
  if ($("loginUsername")) $("loginUsername").required = accessLoginMode === "account";
  if ($("loginPassword")) $("loginPassword").required = accessLoginMode === "account";
}
$("accessModeKey")?.addEventListener("click", () => setAccessLoginMode("key"));
$("accessModeAccount")?.addEventListener("click", () => setAccessLoginMode("account"));
$("accessDialog").addEventListener("close", () => {
  $("controlKey").value = "";
  if ($("loginPassword")) $("loginPassword").value = "";
});
$("accessGuestObservation").querySelector("a").addEventListener("click", () => $("accessDialog").close());
$("accessForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  if (api.authorized || api.portalSessionChanging) return;
  const enteredKey = $("controlKey").value.trim();
  const enteredUser = $("loginUsername")?.value.trim() || "";
  const enteredPass = $("loginPassword")?.value || "";
  $("controlKey").value = "";
  if ($("loginPassword")) $("loginPassword").value = "";
  $("accessError").hidden = true;
  $("saveAccess").disabled = true;
  $("clearAccess").disabled = true;
  try {
    if (accessLoginMode === "account") {
      await api.loginCredentials(enteredUser, enteredPass);
    } else {
      await api.loginPortal(enteredKey);
    }
    if (!api.authorized) return;
    $("accessDialog").close();
    notify(api.portalUsername ? `已登录：${api.portalUsername}（${api.portalRole}）。` : "操作员已登录。");
  } catch (error) {
    $("accessError").textContent = accessError(error);
    $("accessError").hidden = false;
  } finally {
    $("saveAccess").disabled = false;
    $("clearAccess").disabled = false;
    renderControls();
  }
});
$("clearAccess").addEventListener("click", async () => {
  if (api.portalSessionChanging) return;
  $("clearAccess").disabled = true;
  $("saveAccess").disabled = true;
  $("accessError").hidden = true;
  try {
    await api.logoutPortal();
    $("accessDialog").close();
    notify("已退出，当前仅可查看。");
  } catch (_) {
    $("accessError").textContent = "未能确认已退出，请重试。";
    $("accessError").hidden = false;
  } finally {
    $("clearAccess").disabled = false;
    $("saveAccess").disabled = false;
    renderControls();
  }
});
$("newOrderButton").addEventListener("click", () => {
  setInspectorTab("dispatch");
  openObjectDrawer();
  if (!api.authorized) openAccess();
});
$("navigateForm").addEventListener("submit", (event) => {
  event.preventDefault();
  if ($("sendOrderButton").disabled) return;
  const priority = $("taskPriority")?.value || "NORMAL";
  const loadId = $("taskLoadId")?.value?.trim() || "";
  action(() => submitOrder($("toPoint").value, {
    kind: $("taskKind").value,
    pickup: $("pickupPoint").value,
    priority,
    metadata: loadId ? { loadId } : undefined,
  }));
});
$("taskKind").addEventListener("change", renderControls);
for (const btn of document.querySelectorAll("[data-fleet-filter]")) {
  btn.addEventListener("click", () => {
    fleetFilter = btn.dataset.fleetFilter || "all";
    for (const b of document.querySelectorAll("[data-fleet-filter]"))
      b.setAttribute("aria-pressed", String(b.dataset.fleetFilter === fleetFilter));
    renderFleet();
  });
}
// Clear fault button: call the robot bridge's /fleet/reconcile (std_srvs/Trigger) over the
// gateway's /manual/ros rosbridge proxy, authorized by the operator /manual grant.
// The bridge itself refuses unless the robot is stationary, connected and has
// fresh sensors; on success it drops the old order and unblocks.
async function clearRobotFault() {
  const grant = await api.manualAccess();
  const url = new URL(grant.rosbridge, location.origin.replace(/^http/, "ws")).href;
  const reply = await new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    const id = "reconcile-" + Date.now();
    const timer = setTimeout(() => { ws.close(); reject(new Error("车辆没有回应（rosbridge 超时）")); }, 15000);
    ws.onopen = () => ws.send(JSON.stringify({ op: "call_service", id, service: "/fleet/reconcile", type: "std_srvs/srv/Trigger", args: {} }));
    ws.onmessage = (event) => {
      let msg;
      try { msg = JSON.parse(event.data); } catch (_) { return; }
      if (msg.op !== "service_response" || msg.id !== id) return;
      clearTimeout(timer); ws.close(); resolve(msg);
    };
    ws.onerror = () => { clearTimeout(timer); reject(new Error("无法连接车辆（rosbridge）")); };
  });
  if (!reply.result) throw new Error("清除故障失败：" + (typeof reply.values === "string" ? reply.values : "服务不可用"));
  if (!reply.values?.success) throw new Error("车辆拒绝清除故障：" + (reply.values?.message || "未说明原因"));
  return reply.values.message || "可以重新派车";
}
// Confirm station work, acknowledge alerts, lock resources, and vehicle controls.
document.addEventListener("click", (event) => {
  const confirm = event.target.closest?.("[data-confirm-robot]");
  const ack = event.target.closest?.("[data-ack-alert]");
  const unqueue = event.target.closest?.("[data-cancel-queue]");
  const lockBtn = event.target.closest?.("[data-lock-kind]");
  const modeBtn = event.target.closest?.("[data-vehicle-mode]");
  const vdaBtn = event.target.closest?.("[data-vda-action]");
  const clearFault = event.target.closest?.("[data-clear-fault]");
  if (clearFault && !clearFault.disabled) {
    const robotId = clearFault.dataset.clearFault;
    if (window.confirm(`清除 ${robotId} 的故障？只在车辆已停稳、周围安全、急停可用时清除。车辆会丢弃原任务，等待新的派车。`))
      action(async () => {
        const message = await clearRobotFault();
        notify(`${robotId} 故障已清除：${message}`);
      });
  }
  else if (unqueue && !unqueue.disabled) action(async () => {
    await api.cancel(unqueue.dataset.cancelQueue);
    notify("已撤销排队，这个任务不会再派出。");
  });
  else if (confirm && !confirm.disabled) action(async () => {
    await api.confirmStation(confirm.dataset.confirmRobot);
    notify(`${confirm.dataset.confirmRobot} 已确认，继续执行任务。`);
  });
  else if (ack && !ack.disabled) action(async () => {
    await api.acknowledgeAlert(ack.dataset.ackAlert);
    notify("已确认告警。问题解决后告警会自动消失。");
  });
  else if (lockBtn && !lockBtn.disabled) action(async () => {
    const nextLocked = lockBtn.dataset.lockNext === "true";
    const id = lockBtn.dataset.resourceId;
    if (lockBtn.dataset.lockKind === "path") await api.lockPath(id, nextLocked);
    else await api.lockLocation(id, nextLocked);
    notify(`${nextLocked ? "已封锁" : "已解封"} ${id}。`);
    await loadModel();
  });
  else if (modeBtn && !modeBtn.disabled) action(async () => {
    const id = modeBtn.dataset.robotId, mode = modeBtn.dataset.vehicleMode;
    await api.setVehicleMode(id, mode);
    const text = { ACTIVE: "已恢复在线接单", DRAIN: "已设为排空下线", MAINTENANCE: "已切入维保锁定" }[mode] || mode;
    notify(`${id} ${text}。`);
  });
  else if (vdaBtn && !vdaBtn.disabled) action(async () => {
    const id = vdaBtn.dataset.robotId, kind = vdaBtn.dataset.vdaAction;
    if (kind === "stop_charging") {
      await api.stopCharging(id);
      notify(`已向 ${id} 下发停止充电指令。`);
    } else if (kind === "request_factsheet") {
      await api.requestFactsheet(id);
      notify(`已向 ${id} 请求最新设备规格表。`);
    } else if (kind === "init_position") {
      const robot = robots.find((r) => r.id === id);
      if (!robot?.location) throw new Error("车辆当前点位未知，无法重定位。");
      const pt = (model?.points || []).find((p) => p.id === robot.location) || (model?.stations || []).find((s) => s.id === robot.location);
      const x = Number.isFinite(robot.x) ? robot.x : pt?.x;
      const y = Number.isFinite(robot.y) ? robot.y : pt?.y;
      if (!Number.isFinite(x) || !Number.isFinite(y)) throw new Error("车辆坐标未知，无法重定位。");
      // After manual driving the last reported point is stale: report the nearest route point instead.
      // The gateway's start-offset limit (= bridge rejoin_radius_m); dispatch drives the rest of the way.
      const limit = Number(api.capabilities?.startOffsetLimitM) || 0.12;
      const nearest = (model?.points || []).filter((p) => Number.isFinite(p.x) && Number.isFinite(p.y))
        .map((p) => ({ id: p.id, d: Math.hypot(p.x - x, p.y - y) })).sort((a, b) => a.d - b.d)[0];
      if (!nearest || nearest.d > limit) throw new Error(`车辆距最近的路线点${nearest ? ` ${nearest.id} ${nearest.d.toFixed(2)} m` : ""}超过 ${limit.toFixed(2)} m，请先手动开到路线点附近再重定位。`);
      await api.initPosition({
        robotId: id,
        x,
        y,
        theta: Number.isFinite(robot.yaw) ? robot.yaw : 0,
        // No mapId: the openTCS model name (e.g. map_new) is not the robot's map id; the gateway sends its configured one.
        lastNodeId: nearest.id,
      });
      notify(`已向 ${id} 发送点位 ${nearest.id} 重定位指令（距该点 ${nearest.d.toFixed(2)} m）。`);
    }
  });
});
// Manual mode and self-exploration: the rosbridge page (direct.html), outside fleet dispatch.
$("manualMode").addEventListener("click", () => openDirectPage("",
  "手动模式直接驱动车辆，不经过车队调度和交通管制。开始前：在车上停止车队程序并启动普通导航；确认有人看护车辆、急停可用。继续打开手动模式？"));
// Also in the sidebar: in mapping mode the robot is offline in the fleet, so it may not be on the map to select.
for (const id of ["exploreMode", "exploreNav"]) $(id).addEventListener("click", () => openDirectPage("explore",
  "自主探索建图会让车辆脱离车队调度，自己巡航并扫描新地图。确认有人看护车辆、急停可用、场地内无人员走动。继续打开自主探索页面？"));
function openDirectPage(hash, question) {
  if (!window.confirm(question)) return;
  const tab = window.open("", "_blank"); // opened now, inside the click, so it is not blocked as a popup
  action(async () => {
    try {
      const grant = await api.manualAccess();
      // The ROS 2 console (WASD, live SLAM map). The grant's cookie (path /manual) still authorizes its rosbridge.
      const url = new URL("/direct.html", location.origin);
      url.searchParams.set("ros", new URL(grant.rosbridge, location.origin.replace(/^https:/, "wss:")).href);
      url.hash = hash;
      if (tab) { tab.opener = null; tab.location.href = url.href; } else location.assign(url.href);
    } catch (error) {
      tab?.close();
      throw error;
    }
  });
}
// The one path that creates a navigation order, shared by the dispatch form and
// the map's right-click command. Receipts and duplicate protection live in api.
async function submitOrder(to, { kind = "move", pickup = "", priority = "NORMAL", metadata = undefined } = {}) {
  const content = { to, robotId: selectedRobotId };
  if (api.hasUnresolvedCreate?.() || PortalState.unresolved(receiptSnapshot).length)
    throw new Error("上一次派车结果还未确认，请先在历史记录中查看。");
  const isGroup = (id) => typeof id === "string" && id.startsWith("group:") && stationGroups().some(([name]) => `group:${name}` === id);
  const destination = isGroup(content.to) ? { id: content.to, destination: content.to } : destinations().find(point => point.id === content.to);
  if (!destination) throw new Error("目的工位已不可用，请重新选择。");
  const stations = supports("create_transport_order");
  if ((!stations || kind === "move") && !isGroup(content.to)) {
    if (content.robotId && [destination.id, destination.destination].includes(currentRobot()?.location))
      throw new Error("车辆已在这个工位，请选择其他工位。");
  }
  const extra = {};
  if (priority && priority !== "NORMAL") extra.priority = priority;
  if (metadata && Object.keys(metadata).length) extra.metadata = metadata;
  // A taken station does not refuse the dispatch: the gateway queues it and
  // sends it when the station is free (the task list shows the place in line).
  const queuedNote = (result) => result?.queued
    ? `目的工位现在被占用，已排队（第 ${result.position || "?"} 位），空出后自动派出。` : "";
  if (!stations) {
    const result = await api.order({ ...content, ...extra, whenBusy: "queue", requestId: api.id() });
    log(`Order ${result.id} ${result.queued ? "queued" : "accepted"}.`);
    notify(queuedNote(result) || "已派车。");
    return result;
  }
  const station = (id) => isGroup(id) ? id : (destinations().find((p) => p.id === id)?.destination || id);
  const steps = kind === "pickdrop"
    ? [{ station: station(pickup), action: "pick" }, { station: station(to), action: "drop" }]
    : [{ station: station(to), action: kind === "wait" ? "wait" : kind === "charge" ? "charge" : "move" }];
  if (kind === "pickdrop" && (!pickup || pickup === to)) throw new Error("请选择不同的取货工位和送货工位。");
  const result = await api.transport({ robotId: content.robotId || undefined, steps, ...extra, whenBusy: "queue", requestId: api.id() });
  log(`Task ${result?.id || ""} ${result?.queued ? "queued" : "accepted"}.`);
  notify(queuedNote(result) || (kind === "pickdrop" ? "已派车取货。车辆到取货工位后请装货并点“取货完成”。" : "已派车。"));
  return result;
}
for (const [id, operation] of [
  ["estopButton", "pause"],
  ["resumeButton", "resume"],
])
  $(id).addEventListener("click", () =>
    action(async () => {
      const reviewedIds=robots.map(r=>r.id),names=reviewedIds.join('、');
      if(!await reviewFleetOperation(operation,names))return;
      const result = await api.fleet(operation,reviewedIds);
      log(
        `${operation}: ${result.results.map((r) => `${r.id} ${r.accepted ? "requested" : r.detail}`).join("; ")}. Await vehicle confirmation.`,
      );
      notify(
        result.allAccepted
          ? "Request accepted. Awaiting vehicle confirmation."
          : "Some vehicles did not accept the request. See Activity.",
        !result.allAccepted,
      );
    }),
  );
$("cancelOrder").addEventListener("click", () =>
  action(async () => {
    const robot = selectedObject?.kind === "robots"
      ? robots.find(item => item.id === selectedObject.id)
      : null;
    if (!robot?.task) throw new Error("No reported order to withdraw.");
    await api.cancel(robot.task);
    log("Withdrawal requested. Awaiting vehicle confirmation.");
    notify("已请求撤单；等待执行反馈，不代表已停稳。");
  }),
);
// Force cancel: for orders openTCS keeps waiting on (e.g. the robot restarted
// mid-cancel). The server refuses while the vehicle is driving.
$("forceCancel").addEventListener("click", () =>
  action(async () => {
    const robot = selectedObject?.kind === "robots"
      ? robots.find(item => item.id === selectedObject.id)
      : null;
    if (!robot) throw new Error("请先选择车辆。");
    if (!confirm(`强制撤单：立即撤销 ${robot.id} 的全部未完成任务并清除其排队任务。请确认车辆已停稳。继续？`)) return;
    const result = (await api.command({ type: "force_cancel_robot", robotId: robot.id })) || {};
    log(`Force cancel ${robot.id}: withdrawn ${(result.withdrawn || []).join(", ") || "none"}; queue removed ${(result.queueRemoved || []).length}.`);
    notify(`已强制撤单：撤销 ${(result.withdrawn || []).length} 个订单，移除 ${(result.queueRemoved || []).length} 个排队任务。`);
  }),
);
$("refreshModel").addEventListener("click", () => loadModel(true));
function zoom(factor) {
  rtsMap?.zoomBy(factor);
}
$("zoomIn").addEventListener("click", () => (map3d ? map3d.zoom(0.8) : zoom(0.8)));
$("zoomOut").addEventListener("click", () => (map3d ? map3d.zoom(1.25) : zoom(1.25)));
$("fitMap").addEventListener("click", () => {
  if (map3d) return map3d.fit();
  fitMap();
  renderMap();
});
// 2D/3D view switch. 3D loads three.js on first use and only shows: the
// same model, poses, routes, held resources and waiting reasons as 2D.
// Dispatching stays in 2D.
const MAP_VIEW_KEY = "agv.portal.mapView";
function storedMapView() {
  try { return localStorage.getItem(MAP_VIEW_KEY) === "3d" ? "3d" : "2d"; } catch { return "2d"; }
}
let map3dNote = null;
function map3dMessage(text) {
  map3dNote?.remove();
  map3dNote = null;
  if (!text) return;
  map3dNote = document.createElement("p");
  map3dNote.className = "map-3d-message";
  map3dNote.textContent = text;
  $("map3d").append(map3dNote);
}
function setMapView(next, remember = true) {
  if (remember) try { localStorage.setItem(MAP_VIEW_KEY, next); } catch { /* per-viewer preference only */ }
  const is3d = next === "3d";
  $("mapView2d").setAttribute("aria-pressed", String(!is3d));
  $("mapView3d").setAttribute("aria-pressed", String(is3d));
  $("warehouseMap").classList.toggle("view-3d", is3d);
  $("map3d").hidden = !is3d;
  if (!is3d) {
    map3d?.dispose();
    map3d = null;
    map3dMessage("");
    return;
  }
  if (map3d || map3dLoading) return;
  if (!window.Map3D?.webglAvailable()) return map3dMessage("此浏览器或电脑不支持 3D 显示（WebGL 不可用），请使用 2D 视图。");
  map3dLoading = true;
  map3dMessage("正在加载 3D 视图…");
  window.Map3D.loadThree().then(() => {
    map3dLoading = false;
    map3dMessage("");
    if ($("map3d").hidden) return;
    map3d = window.Map3D.mount($("map3d"), { onSelect: (id) => setMapSelection(id ? [id] : []) });
    map3d.setWallMode?.(map3dWallMode);
    map3d.setFollow?.(map3dFollow);
    void loadSceneGeometry();
    renderMap3d();
  }).catch(() => {
    map3dLoading = false;
    map3dMessage("3D 组件未能加载。请检查网络后重试，或使用 2D 视图。");
  });
}
function syncMap3dWallButton() {
  const btn = $("map3dWalls");
  const hasScene = Boolean(sceneGeometry && (sceneGeometry.walls?.length || sceneGeometry.obstacles?.length || sceneGeometry.workcells?.length));
  btn.hidden = !hasScene;
  btn.dataset.wallMode = map3dWallMode;
  btn.textContent = ({ semi: "墙体：半透", solid: "墙体：实体", hidden: "墙体：隐藏" })[map3dWallMode] || "墙体：半透";
}
async function loadSceneGeometry() {
  const generation = ++sceneGeometryGeneration;
  try {
    const value = await api.request("map-scene");
    if (generation !== sceneGeometryGeneration) return;
    sceneGeometry = value?.available && value.scene ? value.scene : null;
  } catch (_) {
    if (generation !== sceneGeometryGeneration) return;
    sceneGeometry = null;
  }
  syncMap3dWallButton();
  renderMap3d();
}
function renderMap3d() {
  if (!map3d) return;
  const live = !guestOverview() && connected();
  syncMap3dWallButton();
  map3d.update(window.Map3D.describe({
    model: overviewMapModel(), scene: sceneGeometry, robots: live ? robots : [], orders: live ? orders : [], poses: livePoses,
    traffic: window.TrafficOverlay, context: trafficContext(),
  }));
  map3d.setSelection(mapSelection);
}
$("mapView2d").addEventListener("click", () => setMapView("2d"));
$("mapView3d").addEventListener("click", () => setMapView("3d"));
$("map3dTop").addEventListener("click", () => map3d?.top());
$("map3dOblique").addEventListener("click", () => map3d?.oblique());
$("map3dWalls").addEventListener("click", () => {
  map3dWallMode = map3dWallMode === "semi" ? "solid" : map3dWallMode === "solid" ? "hidden" : "semi";
  map3d?.setWallMode?.(map3dWallMode);
  syncMap3dWallButton();
});
$("map3dFollow").addEventListener("click", () => {
  map3dFollow = !map3dFollow;
  $("map3dFollow").setAttribute("aria-pressed", String(map3dFollow));
  map3d?.setFollow?.(map3dFollow);
});
setMapView(storedMapView(), false);
for (const checkbox of document.querySelectorAll("[data-layer]"))
  checkbox.addEventListener("change", () => {
    $("mapSvg").dataset[checkbox.dataset.layer] = String(checkbox.checked);
  });
for (const button of document.querySelectorAll("[data-map-focus]"))
  button.addEventListener("click", () => {
    const kind=button.dataset.mapFocus,group=model?.[kind]||[],dialog=document.createElement('dialog');dialog.className='object-catalog';dialog.setAttribute('aria-label','运行模型对象');
    const title=document.createElement('h2');title.textContent=({points:'点位',paths:'路线',stations:'停车工位'})[kind]||'对象';dialog.append(title);
    const close=document.createElement('button');close.textContent='关闭';close.className='button';close.onclick=()=>dialog.close();dialog.append(close);
    for(const item of group){const row=document.createElement('button');row.className='button';row.textContent=item.label||item.name||item.id;row.onclick=()=>{dialog.close();selectObject(kind,item.id);};dialog.append(row);}
    if(!group.length){const empty=document.createElement('p');empty.textContent='当前模型没有此类对象。';dialog.append(empty);}
    dialog.addEventListener('close',()=>dialog.remove());document.body.append(dialog);dialog.showModal();
  });
const svg = $("mapSvg");
rtsSelectionBar = document.createElement("div");
rtsSelectionBar.className = "rts-selection-bar";
rtsSelectionBar.setAttribute("role", "status");
$("warehouseMap").append(rtsSelectionBar);
function renderSelectionBar() {
  if (!rtsSelectionBar) return;
  const live = new Set(rtsVehicles.map((v) => v.id));
  mapSelection = mapSelection.filter((id) => live.has(id) || robots.some((r) => r.id === id));
  const text = guestOverview() ? "" : mapSelection.length
    ? `已选 ${mapSelection.length} 辆：${mapSelection.join("、")} · 点击或右键工位派车 · Esc 取消选择`
    : rtsVehicles.length ? "点选车辆，或 Shift+拖动框选 · 滚轮缩放 · 拖动平移" : "";
  setIfChanged(rtsSelectionBar, "textContent", text);
  rtsSelectionBar.hidden = !text;
}
// Accepted map dispatches drawn right away as a dashed "heading to" line; the
// line is only the operator's accepted intent, never a planned route. It
// clears when the vehicle reports the destination or after three minutes.
// openTCS routes, held resources and waiting reasons (read-only).
function renderTraffic(unit, guest) {
  const overlay = window.TrafficOverlay;
  if (!overlay || guest || !connected()) {
    setIfChanged($("trafficOverlay"), "innerHTML", "");
    $("trafficAlerts").hidden = true;
    return;
  }
  const shown = overviewMapModel() || { points: [], paths: [], stations: [] };
  const points = new Map([...shown.points, ...shown.stations].filter(validXY).map((p) => [p.id, pointXY(p)]));
  const paths = new Map(shown.paths.filter((p) => points.has(p.source) && points.has(p.target))
    .map((p) => [p.id, [points.get(p.source), points.get(p.target)]]));
  const positions = new Map(rtsVehicles.map((v) => [v.id, [v.x, v.y]]));
  setIfChanged($("trafficOverlay"), "innerHTML",
    overlay.render({ robots, orders, geometry: { points, paths }, positions, unit, selected: mapSelection, context: trafficContext() }));
  const alerts = overlay.alerts(robots, orders, trafficContext());
  setIfChanged($("trafficAlerts"), "textContent", alerts.map((a) => `${a.id}：${a.text}`).join(" · "));
  $("trafficAlerts").hidden = !alerts.length;
  $("trafficAlerts").dataset.level = alerts.some((a) => a.level === "alert") ? "alert" : "warn";
}
function renderIntents(unit) {
  const layer = $("rtsIntents");
  const stations = new Map((model?.stations || []).filter(validXY).map((s) => [s.id, pointXY(s)]));
  const now = Date.now();
  let markup = "";
  for (const [robotId, intent] of rtsIntents) {
    const robot = robots.find((r) => r.id === robotId);
    if (now - intent.at > 180000 || [intent.pointId, intent.stationId].includes(robot?.location)) {
      rtsIntents.delete(robotId);
      continue;
    }
    const from = rtsVehicles.find((v) => v.id === robotId), to = stations.get(intent.stationId);
    // Once openTCS reports the planned route, that replaces the intent line.
    if (!from || !to || window.TrafficOverlay?.remainingRoute(robot, orders).length) continue;
    markup += `<g class="rts-intent"><title>${esc(robotId)} → ${esc(intent.stationId)}（已受理，等待到站）</title><path d="M${from.x} ${from.y} L${to[0]} ${to[1]}" stroke-width="${2 * unit}" stroke-dasharray="${6 * unit} ${5 * unit}"/><circle cx="${to[0]}" cy="${to[1]}" r="${13 * unit}" stroke-width="${2 * unit}"/></g>`;
  }
  setIfChanged(layer, "innerHTML", markup);
}
function setMapSelection(ids) {
  mapSelection = [...new Set(ids)];
  if (mapSelection.length === 1) {
    selectedRobotId = mapSelection[0];
    selectedObject = { kind: "robots", id: mapSelection[0] };
  } else if (selectedObject?.kind === "robots") selectedObject = null;
  render();
}
function stationLabel(id) {
  const station = (model?.stations || []).find((s) => s.id === id);
  return station?.label || station?.name || id;
}
function stationCommand(stationId, x, y) {
  if (guestOverview()) return;
  const plan = RtsMap.dispatchPlan(stationId, mapSelection, destinations());
  const title = `派车到 ${stationLabel(stationId)}`;
  if (plan.kind === "unavailable")
    return RtsMap.commandCard({ x, y, title, lines: ["该工位当前不能作为目的站（已占用锁定，或不在已发布的运行模型里）。"] });
  if (plan.kind === "no-selection")
    return RtsMap.commandCard({ x, y, title, lines: ["先点选一辆车（或 Shift+拖动框选），再右键工位派车。"] });
  const choices = plan.kind === "single" ? [plan.robotId] : plan.robotIds;
  RtsMap.commandCard({
    x, y, title, choices, confirmLabel: "派车",
    lines: [
      plan.kind === "single" ? `车辆：${plan.robotId}` : "一个工位一次派一辆车，请选择：",
      "将通过 openTCS 下发导航订单；受理只代表订单已接收，到站以车辆反馈为准。",
    ],
    onConfirm: async (robotId, card) => {
      if (busy) return card.setStatus("上一个请求还在等待回执。", "error");
      selectedRobotId = robotId;
      selectedObject = { kind: "robots", id: robotId };
      renderControls();
      if ($("sendOrderButton").disabled) return card.setStatus($("dispatchHint").textContent, "error");
      let outcome = null;
      await action(async () => { outcome = await submitOrder(plan.destination.id); });
      if (outcome) {
        rtsIntents.set(robotId, { stationId, pointId: plan.destination.id, at: Date.now() });
        renderMap();
        card.done(outcome.queued ? `已加入排队（第 ${outcome.position || "?"} 位），空出后自动派出。` : `已受理：订单 ${outcome.id || ""}。等待车辆执行反馈。`, "ok");
      }
      else card.done(`未受理：${lastActionError || "请求失败"}`, "error");
    },
  });
}
rtsMap = window.RtsMap?.mount({
  svg,
  host: $("warehouseMap"),
  getCamera: () => camera,
  setCamera: (next) => { camera = next; applyCamera(); },
  getFit: () => fitCamera,
  unit: () => mapUnit,
  canSelect: () => !guestOverview(),
  vehicles: () => rtsVehicles,
  getSelection: () => mapSelection,
  setSelection: setMapSelection,
  openDetails: (id) => { mapSelection = [id]; selectObject("robots", id); },
  onStationCommand: stationCommand,
  stations: () => (model?.stations || []).filter(validXY).map((s) => {
    const [x, y] = pointXY(s);
    return { id: s.id, x, y };
  }),
  onEmptyCommand: (x, y) => {
    if (guestOverview() || !mapSelection.length) return;
    RtsMap.commandCard({ x, y, title: "选择目的工位", lines: ["右键地图上的工位（小方块）把所选车辆派过去。"] });
  },
  onPointer: (p) => {
    if (model?.points.length)
      $("mapCoordinates").textContent = `X ${(p.x / 60).toFixed(2)} · Y ${(-p.y / 60).toFixed(2)} m`;
  },
  minimap: () => {
    const shown = overviewMapModel() || { points: [], paths: [], stations: [] };
    const byId = new Map(shown.points.filter(validXY).map((p) => [p.id, pointXY(p)]));
    return {
      points: [...byId.values(), ...shown.stations.filter(validXY).map(pointXY)],
      paths: shown.paths.map((p) => [byId.get(p.source), byId.get(p.target)]).filter(([a, b]) => a && b),
      stations: shown.stations.filter(validXY).map(pointXY),
      vehicles: rtsVehicles.map((v) => ({ ...v, selected: mapSelection.includes(v.id) })),
    };
  },
});
document.addEventListener("keydown", (event) => {
  if (event.key !== "Escape" || !mapSelection.length || document.querySelector("dialog[open], .rts-command-card")) return;
  setMapSelection([]);
});
function clock() {
  $("sessionClock").textContent = OV.formatTime(new Date(), { date: false });
  $("dataFreshness").textContent =
    connected() && lastStateAt
      ? "实时 · " + (Date.now() - lastStateAt < 5000 ? "刚刚更新" : Math.floor((Date.now() - lastStateAt) / 1000) + " 秒前更新")
      : stateReceived
        ? "状态已过期"
        : "等待车队状态";
  if (portalReady) renderPortal();
}
window.addEventListener("resize", renderMap);
function restoreRoute() {
  const route = PortalState.route(location.hash.split("?")[0]);
  if (!location.hash.includes("?") && location.hash !== "#/" + route)
    history.replaceState(null, "", "#/" + route);
  setView(route, false);
}
window.addEventListener("hashchange", restoreRoute);
if (window.LiveVehiclePoses) {
  livePoseMonitor = window.LiveVehiclePoses.monitor({
    request: (signal) => api.request("sim-publishing/live-poses", undefined, { signal }),
    active: () => api.authorized && document.visibilityState !== "hidden" &&
      PortalState.route(location.hash) === "operations" &&
      (connectionCapabilities || api.capabilities)?.environment === "SIM" ?
      JSON.stringify([api.scope, api.keyRevision]) : null,
    onChange: renderLiveVehicles,
  });
  setInterval(livePoseMonitor.tick, 150);
  document.addEventListener("visibilitychange", livePoseMonitor.tick);
  if (guestMonitor) {
    guestPoseMonitor = window.LiveVehiclePoses.monitor({
      request: (signal) => window.OverviewVideo.readObservation('/live-poses', signal),
      active: () => {
        const observation = guestObservation();
        return observation?.model ? JSON.stringify([api.scope, observation.map.releaseId, observation.map.mapId]) : null;
      },
      onChange: renderLiveVehicles,
    });
    function refreshGuestObservation() {
      guestMonitor.tick();
      guestPoseMonitor.tick();
      const observation = guestObservation();
      if (observation?.map && !guestMapBackground(observation) && Date.now() >= guestBackgroundRetryAt) {
        guestBackgroundRetryAt = Date.now() + 8000;
        loadBackground();
      }
    }
    setInterval(refreshGuestObservation, 150);
    document.addEventListener('visibilitychange', refreshGuestObservation);
  }
}
restoreRoute();
render();
clock();
setInterval(clock, 1000);
async function boot() {
  try {
    layout = await api.start();
    syncProtectedPlaceNames();
    try { connectionCapabilities=api.capabilities || await api.request("capabilities"); }
    catch (_) { connectionCapabilities=null; }
    bootError = "";
    render();
    await loadModel();
    setInterval(() => loadModel(), 30000);
  } catch (error) {
    if (bootError !== error.message) {
      log("Unable to load the fleet. " + error.message, true);
      bootError = error.message;
    }
    renderPortal();
    setTimeout(boot, 4000);
  }
}
boot();
function clearInactiveSceneBackground(status,fresh) {
  const latest=status?.activePublication;
  if(!fresh||!latest||typeof latest.status!=="string")return;
  if(["RETIRED","REJECTED","UNKNOWN"].includes(latest.status)||(sceneGeometry?.source==="published-scene"&&latest.releaseId!==sceneGeometry.releaseId&&latest.status!=="READY")) {
    if(sceneGeometry?.source==="published-scene"){sceneGeometryGeneration++;sceneGeometry=null;syncMap3dWallButton();renderMap3d();}
  }
  if(background?.source!=="published-scene")return;
  if(!["RETIRED","REJECTED","UNKNOWN"].includes(latest.status)&&!(latest.releaseId!==background.releaseId&&latest.status!=="READY"))return;
  backgroundGeneration++;background=null;
  const image=$("mapBackground");image.onload=null;image.onerror=null;image.removeAttribute("href");
  $("backgroundCaption").textContent="场景导航底图已停止作为当前发布底图。";
  $("backgroundCaption").hidden=false;renderMap();
}
// Background map picker: operators choose among maps imported in the map editor.
async function refreshMapPicker() {
  const select = $("liveMapPick");
  if (!mapPickOperator) { select.hidden = true; return; }
  try {
    const [catalog, current] = await Promise.all([api.request("map-workspace/catalog"), api.request("map-background")]);
    const maps = catalog.rasters.filter((r) => !r.builtin);
    const builtin = catalog.rasters.find((r) => r.builtin);
    select.replaceChildren(
      new Option(`内置地图${builtin?.name ? "：" + builtin.name : ""}`, ""),
      ...maps.map((r) => new Option(r.name || (r.originalImage || r.id).replace(/\.[^.]+$/, ""), r.id)),
    );
    select.value = current.map?.source === "selected" ? current.map.id : "";
    select.disabled = current.map?.source === "published-scene"; // a published SIM scene owns the background
    select.title = select.disabled ? "已发布的仿真场景正在使用自己的底图" : "选择运行底图；在地图编辑器中“导入 ROS 地图”可添加更多";
    select.hidden = false;
  } catch (error) {
    select.hidden = true;
    log("无法读取地图列表。 " + error.message, true);
  }
}
$("liveMapPick").addEventListener("change", () => {
  const rasterId = $("liveMapPick").value || null;
  action(async () => {
    await api.request("map-background/selection", { rasterId });
    await loadBackground();
    notify(rasterId ? "运行底图已切换。" : "已改回内置地图。");
  }).finally(refreshMapPicker);
});
async function loadBackground() {
  const generation=++backgroundGeneration,image=$("mapBackground");
  background=null;image.onload=null;image.onerror=null;image.removeAttribute("href");
  $("backgroundCaption").textContent="正在核对当前导航底图…";
  $("backgroundCaption").hidden=false;
  try {
    const value = await api.request("map-background");
    if(generation!==backgroundGeneration)return;
    if (!value.available) {$("backgroundCaption").textContent="当前没有已发布的导航底图。";renderMap();return;}
    const candidate = value.map,
      image = $("mapBackground");
    const [ox, oy, yaw] = candidate.origin,
      r = candidate.resolution * 60;
    image.setAttribute("width", candidate.width);
    image.setAttribute("height", candidate.height);
    image.setAttribute(
      "transform",
      `matrix(${[r * Math.cos(yaw), -r * Math.sin(yaw), r * Math.sin(yaw), r * Math.cos(yaw), ox * 60 - r * candidate.height * Math.sin(yaw), -oy * 60 - r * candidate.height * Math.cos(yaw)].join(" ")})`,
    );
    image.onload = () => {
      if(generation!==backgroundGeneration)return;
      background = candidate;
      $("backgroundCaption").textContent =
        `导航底图：${background.name} · ${background.resolution} 米/格 · 路网独立叠加`;
      $("backgroundCaption").hidden = false;
      fitMap();
      renderMap();
    };
    image.onerror = () => {
      if(generation!==backgroundGeneration)return;
      image.removeAttribute("href");
      background = null;
      $("backgroundCaption").textContent = "导航底图不可用";
      $("backgroundCaption").hidden = false;
      renderMap();
    };
    image.setAttribute("href", candidate.imageUrl || "/api/v1/map-background/image.png");
  } catch (error) {
    if(generation!==backgroundGeneration)return;
    image.removeAttribute("href");background=null;
    $("backgroundCaption").textContent="导航底图读取失败，请重新核对当前发布版本。";
    renderMap();
    log("导航底图不可用。 " + error.message, true);
  }
}
var moduleCatalog = null;
function ensureModuleCatalog() {
  if (!moduleCatalog && window.PortalModules) {
    moduleCatalog = new window.PortalModules.ModuleRegistry();
  }
  return moduleCatalog;
}
function renderModulesPanel() {
  const host = $("modulesPanel");
  const catalog = ensureModuleCatalog();
  if (!host || !catalog) return;
  const list = catalog.list();
  const kernel = catalog.kernel || {};
  const controlModes = list.filter((m) => m.kind === "control_mode");
  const packages = list.filter((m) => m.kind !== "control_mode");
  const safetyClassBadge = (cls) => {
    const label = window.PortalModules.safetyLabel(cls);
    const tone = String(cls || "").startsWith("UNSAFE") ? "unsafe" : cls === "SIM_ISOLATED" ? "sim" : cls === "READ_ONLY" ? "readonly" : "safe";
    return `<span class="module-safety-pill tone-${tone}" title="${esc(cls || "")}">${esc(label)}</span>`;
  };
  const entryLink = (m) => {
    if (!m.clientEntry) return "";
    const href = m.clientEntry.startsWith("#") ? "./" + m.clientEntry : m.clientEntry;
    const label = m.id === "mode.direct_rosbridge" ? "打开直连遥控" : "打开入口";
    return `<a class="button button-small button-quiet" href="${esc(href)}">${label}</a>`;
  };
  host.innerHTML =
    `<div class="modules-header">` +
      `<div><h3>内核与功能模块</h3><p>内核：${esc(kernel.name || "Fleetserver + openTCS")} ${esc(kernel.opentcsVersion || "7.5.0")} · 每个功能与操控模式保持独立接口与安全隔离。</p></div>` +
      `<button type="button" class="button button-small" id="refreshModulesBtn">刷新模块</button>` +
    `</div>` +
    `<div class="modules-section"><h4>操控模式（互斥切换）</h4><div class="modules-grid">${controlModes
      .map(
        (m) =>
          `<div class="module-card ${m.enabled ? "is-on" : "is-off"}">` +
            `<div class="module-card-top"><strong>${esc(m.name)}</strong>${safetyClassBadge(m.safetyClass)}</div>` +
            `<p>${esc(m.description || "")}</p>` +
            `<div class="module-card-foot"><span class="module-id">${esc(m.id)}${m.mutuallyExclusiveWith?.length ? " · 互斥：" + esc(m.mutuallyExclusiveWith.join(", ")) : ""}</span>${entryLink(m)}</div>` +
          `</div>`,
      )
      .join("")}</div></div>` +
    `<div class="modules-section"><h4>模块化功能包</h4><div class="modules-grid">${packages
      .map(
        (m) =>
          `<div class="module-card ${m.enabled ? "is-on" : "is-off"}">` +
            `<div class="module-card-top"><strong>${esc(m.name)}</strong><span class="module-state-tag">${m.enabled ? "已启用" : "未启用"}</span></div>` +
            `<div class="module-card-meta">${safetyClassBadge(m.safetyClass)}</div>` +
            `<p>${esc(m.description || "")}</p>` +
            `<div class="module-card-foot"><span class="module-id">${esc(m.id)}</span>${entryLink(m)}</div>` +
          `</div>`,
      )
      .join("")}</div></div>`;
  const btn = $("refreshModulesBtn");
  if (btn) btn.onclick = () => loadModules();
}
async function loadModules() {
  const catalog = ensureModuleCatalog();
  if (!catalog) return;
  try {
    const payload = await api.request("modules");
    catalog.mergeBackend(payload);
  } catch (_) {
    // Keep built-in frontend module descriptor list if backend /modules is unavailable.
  }
  renderModulesPanel();
}
loadBackground();
loadModules();
function includeStoredUpdateBlockers() {
  return api.authorized || !api.portalSessionURL?.() || api.hasSubmittedInTab?.() === true;
}
window.PortalUpdates?.addGuard('operations',()=>{
  if(busy)return '工作台正在提交操作，请等待本次操作返回；结果不明时到“事件与对账 → 命令回执”核对。';
  const options={includeStored:includeStoredUpdateBlockers()};
  return mapReleaseView?.controller?.updateBlocker?.(options)||simulationRunView?.controller?.updateBlocker?.(options)||scenarioView?.controller?.updateBlocker?.(options)||environmentView?.updateBlocker?.()||scenarioView?.updateBlocker?.()||window.PortalUpdates.apiBlocker(api,options)||'';
});

// Product shell: one object inspector and in-memory, same-origin editor sessions.
const objectDrawer=document.createElement('dialog');objectDrawer.id='objectDrawer';
objectDrawer.setAttribute('aria-label','对象详情与操作');
objectDrawer.innerHTML='<button class="button drawer-close" aria-label="关闭对象详情">关闭</button>';
objectDrawer.append(document.querySelector('.inspector'));document.body.append(objectDrawer);
objectDrawer.querySelector('button').onclick=()=>objectDrawer.close();
const chooseForSimulation=document.createElement('button');chooseForSimulation.className='button eng-only drawer-sim-action';chooseForSimulation.textContent='用所选车辆配置单次验证';objectDrawer.append(chooseForSimulation);
chooseForSimulation.onclick=()=>{if(selectedObject?.kind!=='robots')return;const id=selectedObject.id;if(!simulationRunView||simulationRunView.controller.state.busy)return;simulationRunView.controller.act(async()=>{simulationRunView.controller.selectRobot(id);await simulationRunView.controller.refresh();}).catch(()=>{});setSimTab("single");setView('simulation');objectDrawer.close();};
function openObjectDrawer(){chooseForSimulation.hidden=selectedObject?.kind!=='robots';if(!objectDrawer.open)objectDrawer.showModal();}
const editorDialog=document.createElement('dialog');editorDialog.id='editorWorkspace';editorDialog.setAttribute('aria-label','场地编辑工作区');document.body.append(editorDialog);
let editorFrame=null;
document.addEventListener('click',event=>{const link=event.target.closest('a[href]');if(!link||event.ctrlKey||event.metaKey||event.shiftKey)return;const url=new URL(link.href,location.href);if(url.origin!==location.origin||!['/scene-builder.html','/editor.html'].includes(url.pathname))return;event.preventDefault();editorDialog.replaceChildren();editorFrame=document.createElement('iframe');editorFrame.title=url.pathname.includes('scene-builder')?'场景搭建与路线规划':'ROS地图导入与编辑';url.searchParams.set('embedded','1');editorFrame.src=url.href;editorDialog.append(editorFrame);editorDialog.showModal();});
editorDialog.addEventListener('cancel',event=>{event.preventDefault();editorFrame?.contentWindow.postMessage({type:'fleet-editor-close-request'},location.origin);});
window.addEventListener('message',event=>{if(event.origin!==location.origin||!editorFrame||event.source!==editorFrame.contentWindow)return;if(event.data?.type==='fleet-editor-auth-request'){if(!api.portalSessionURL?.()&&api.authorized&&api.key)editorFrame.contentWindow.postMessage({type:'fleet-editor-auth-key',key:api.key},location.origin);return;}if(event.data?.type==='fleet-editor-close'){editorDialog.close();editorDialog.replaceChildren();editorFrame=null;sceneLibraryView?.controller.refresh();refreshMapPicker();if(event.data.view==='simulation'){setView('simulation');simulationRunView?.controller.refresh();}}});
async function restoreReplayLink(){if(replayActive||!replayView||!api.authorized)return;const target=replayLinkTarget();if(target)await replayView.open(target);}

window.PortalUpdates?.addReviewAction?.('operations',()=>{
  const options={includeStored:includeStoredUpdateBlockers()};
  let target=null;
  if(mapReleaseView?.controller?.updateBlocker?.(options))target={route:'maps',id:'mapReleaseView',label:'前往核对原发布'};
  else if(simulationRunView?.controller?.updateBlocker?.(options))target={route:'simulation',id:'singleTaskPanel',label:'前往核对原单次任务'};
  else if(scenarioView?.controller?.updateBlocker?.(options)||scenarioView?.updateBlocker?.())target={route:'simulation',id:'scenarioAdvancedPanel',label:'前往核对原作业方案'};
  else if(environmentView?.updateBlocker?.())target={route:'simulation',id:'simulationEnvironmentView',label:'前往核对原服务操作'};
  else if(window.PortalUpdates.apiBlocker(api,options))target={route:'events',id:'receiptView',label:'前往命令回执'};
  if(!target)return null;
  return {label:target.label,go(){
    if(editorFrame)return '编辑器仍打开，原草稿已保留。请先保存或明确放弃修改，再通过编辑器原有返回入口关闭；返回后再次点击核对入口。';
    if(replayActive)replayView?.close();
    setView(target.route,false);
    if(location.hash!=='#/'+target.route)location.hash='/'+target.route;
    const panel=$(target.id);if(!panel)return '已打开对应页面，暂未定位到原请求区。请按页面中的核对入口读取原记录。';
    if(target.id==='mapReleaseView')setMapsTab('publishing');
    if(target.id==='singleTaskPanel')setSimTab('single');
    if(target.id==='scenarioAdvancedPanel')setSimTab('scenario');
    if(panel.tagName==='DETAILS')panel.open=true;
    const section=panel.closest?.('details');if(section)section.open=true;
    panel.scrollIntoView?.({block:'start',behavior:'smooth'});
    return '已打开原请求所在区域。这里只查看与核对，不会重发原操作；核对后请再次明确点击更新。';
  }};
});
api.watchPortalSession();
window.PortalUpdates?.ready();

function reviewFleetOperation(operation,names){return new Promise(resolve=>{const dialog=document.createElement('dialog');dialog.className='object-catalog';dialog.setAttribute('aria-label','审阅全车运营控制');const title=document.createElement('h2');title.textContent=operation==='pause'?'请求全部车辆运营暂停':'请求全部车辆恢复';const scope=document.createElement('p');scope.textContent='涉及车辆：'+names;const note=document.createElement('p');note.textContent='这是运营控制请求；受理后须核对车辆反馈。它不提供安全急停保证。';const cancel=document.createElement('button');cancel.className='button';cancel.textContent='返回，不发送';const confirm=document.createElement('button');confirm.className='button button-primary';confirm.textContent='确认向全部车辆发送请求';let result=false;cancel.onclick=()=>dialog.close();confirm.onclick=()=>{result=true;dialog.close();};dialog.append(title,scope,note,cancel,confirm);dialog.addEventListener('close',()=>{dialog.remove();resolve(result);});document.body.append(dialog);dialog.showModal();});}
