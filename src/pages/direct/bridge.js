// The swap seam (Phase 0 of the ROS bridge integration).
//
// Bridge interface -- both implementations below expose exactly this shape,
// so app.js never needs to know whether it's talking to the real robot or
// the offline mock:
//
//   onPose(cb)               cb({x, y, yaw})            -- meters, radians
//   onMap(cb)                cb(rawOccupancyGridMsg)    -- raw nav_msgs/OccupancyGrid
//   onPath(cb)               cb([{x, y}, ...])          -- the planner's current path, map frame
//   publishBoxes(rects)      object boxes the planner must avoid; flat
//                            [xmin, ymin, xmax, ymax, ...] in map-frame meters
//   onConnectionChange(cb)   cb(connected: boolean)
//   sendGoal(x, y, yaw)      publish a nav goal
//   setPose(x, y, yaw)       set localization (initialpose)
//   jog(vx, wz)              HOLD this velocity -- publishes at 10 Hz until stopJog()
//   stopJog()                stop publishing + send explicit zero velocities
//   cancel()                 cancel all in-progress nav goals
//
// Note on jog(): the repeat timer lives *inside* the bridge, not in the UI.
// A dead-man switch that depends on the UI remembering to re-publish every
// 100ms is one forgotten code path away from a robot that keeps driving, so
// the bridge owns the cadence and the UI only says "start" and "stop".

const JOG_PUBLISH_INTERVAL_MS = 100; // 10 Hz -- firmware watchdog is 200ms, so
                                     // this leaves 2 missed frames of margin.
                                     // Never raise above 200ms.
const JOG_STOP_REPEATS = 3; // redundant zero-velocity publishes on release

// Acceleration limits. Publishing the full target velocity on the first tick
// is a step input, which the motors answer with a jerk; ramp instead.
// At these rates a jog reaches full speed in ~0.5s.
const JOG_ACCEL_LINEAR = 0.2; // m/s^2
const JOG_ACCEL_ANGULAR = 0.6; // rad/s^2

/**
 * Moves `current` toward `target` by at most `maxStep`.
 * @returns {number}
 */
function rampToward(current, target, maxStep) {
  if (current < target) return Math.min(current + maxStep, target);
  if (current > target) return Math.max(current - maxStep, target);
  return target;
}

/** Quaternion (z, w) for a yaw rotation about Z. */
function quaternionFromYaw(yaw) {
  return { x: 0, y: 0, z: Math.sin(yaw / 2), w: Math.cos(yaw / 2) };
}

/** RViz's /initialpose covariance: 0.25 on x and y, 0.068 on yaw. */
function initialPoseCovariance() {
  const covariance = new Array(36).fill(0);
  covariance[0] = 0.25;
  covariance[7] = 0.25;
  covariance[35] = 0.068;
  return covariance;
}

/**
 * Self-contained offline simulator. Implements the same interface (including
 * the same jog timer semantics) so Phase 2/3 interactions can be developed
 * and clicked through with no robot present, via ?ros=mock.
 */
function createMockBridge() {
  const poseListeners = [];
  const mapListeners = [];
  const pathListeners = [];
  const connectionListeners = [];
  const statusListeners = [];
  const exploreStatusListeners = [];
  const controlModeListeners = [];
  let controlMode = { mode: "mapping_slam", detail: "" };
  const emitPath = (path) => pathListeners.forEach((cb) => cb(path));
  let goalCount = 0;
  let goalId = null;
  const emitStatus = (status) => goalId && statusListeners.forEach((cb) => cb({ id: goalId, status }));
  const emitExploreStatus = (payload) => exploreStatusListeners.forEach((cb) => cb({ ...payload }));

  // A plain 5m x 5m room with border walls, shaped like a real nav_msgs/OccupancyGrid.
  const resolution = 0.05;
  const width = 100;
  const height = 100;
  const fullData = new Int8Array(width * height).fill(0);
  for (let col = 0; col < width; col++) {
    fullData[col] = 100;
    fullData[(height - 1) * width + col] = 100;
  }
  for (let row = 0; row < height; row++) {
    fullData[row * width] = 100;
    fullData[row * width + width - 1] = 100;
  }
  // Test cases for map.js's wall/object detection in ?ros=mock: a chair (four
  // legs 0.45 m apart) gets an object box, a lone post stays a grey speck, and
  // a wall broken into fragments with 5 cm gaps is drawn as one wall.
  [[15, 70], [24, 70], [15, 79], [24, 79], [75, 25]].forEach(([col, row]) => {
    fullData[row * width + col] = 100;
  });
  for (let col = 55; col < 95; col += 3) {
    fullData[50 * width + col] = 100;
    fullData[50 * width + col + 1] = 100;
  }
  let data = new Int8Array(fullData);
  const fakeMap = {
    info: { resolution, width, height, origin: { position: { x: 0, y: 0 } } },
    data,
  };

  let pose = { x: 2.5, y: 2.5, yaw: 0 };
  let goalAnimation = null;
  let failTimer = null;
  let jogTimer = null;
  let exploreTimer = null;
  let exploreState = {
    state: "IDLE",
    enabled: false,
    frontiersCount: 0,
    activeGoal: null,
    blacklistedCount: 0,
    visitedGoals: 0,
    reason: "待机",
  };
  let exploreStep = 0;
  const exploreWaypoints = [
    { x: 1.4, y: 1.4 },
    { x: 3.6, y: 1.4 },
    { x: 3.6, y: 3.6 },
    { x: 1.4, y: 3.6 },
  ];

  function emitPose(source = "amcl") {
    poseListeners.forEach((cb) => cb({ ...pose, source }));
  }

  function revealAround(cx, cy, radiusM) {
    const rCells = Math.ceil(radiusM / resolution);
    const cc = Math.floor(cx / resolution);
    const cr = Math.floor(cy / resolution);
    for (let dr = -rCells; dr <= rCells; dr++) {
      const rr = cr + dr;
      if (rr < 0 || rr >= height) continue;
      for (let dc = -rCells; dc <= rCells; dc++) {
        const rc = cc + dc;
        if (rc < 0 || rc >= width) continue;
        if (Math.hypot(dc * resolution, dr * resolution) <= radiusM) {
          const idx = rr * width + rc;
          data[idx] = fullData[idx];
        }
      }
    }
    fakeMap.data = data;
    mapListeners.forEach((cb) => cb({ info: fakeMap.info, data: new Int8Array(data) }));
  }

  function stopExploreTimer(nextState, reason) {
    if (exploreTimer) {
      clearInterval(exploreTimer);
      exploreTimer = null;
    }
    if (nextState) {
      exploreState = {
        ...exploreState,
        state: nextState,
        enabled: false,
        activeGoal: null,
        reason: reason || exploreState.reason,
      };
      emitExploreStatus(exploreState);
    }
  }

  function stopGoalAnimation() {
    if (goalAnimation) {
      clearInterval(goalAnimation);
      goalAnimation = null;
    }
    if (failTimer) {
      clearTimeout(failTimer);
      failTimer = null;
    }
  }

  setTimeout(() => mapListeners.forEach((cb) => cb(fakeMap)), 0);
  setTimeout(() => connectionListeners.forEach((cb) => cb(true)), 0);
  setTimeout(() => emitExploreStatus(exploreState), 0);

  return {
    onPose(cb) {
      poseListeners.push(cb);
      cb({ ...pose, source: exploreState.enabled ? "slam" : "amcl" });
    },
    onMap(cb) {
      mapListeners.push(cb);
    },
    onConnectionChange(cb) {
      connectionListeners.push(cb);
      cb(true);
    },
    onPath(cb) {
      pathListeners.push(cb);
    },
    onGoalStatus(cb) {
      statusListeners.push(cb);
    },
    onExploreStatus(cb) {
      exploreStatusListeners.push(cb);
      cb({ ...exploreState });
    },
    onControlMode(cb) {
      controlModeListeners.push(cb);
      cb({ ...controlMode });
    },
    setMappingMode(enabled, cb) {
      const target = enabled ? "mapping_slam" : "fleet";
      controlMode = { mode: "switching", target, detail: "模拟切换中" };
      controlModeListeners.forEach((fn) => fn({ ...controlMode }));
      setTimeout(() => {
        controlMode = { mode: target, detail: "" };
        controlModeListeners.forEach((fn) => fn({ ...controlMode }));
      }, 1500);
      if (cb) cb({ success: true, message: "" });
    },
    setExploreEnabled(enabled) {
      if (!enabled) {
        emitPath([]);
        stopExploreTimer("PAUSED", "自动扫图已暂停");
        return;
      }
      stopGoalAnimation();
      if (exploreState.state === "IDLE" || exploreState.state === "COMPLETED") {
        data = new Int8Array(width * height).fill(-1);
        exploreStep = 0;
        exploreState.visitedGoals = 0;
        revealAround(pose.x, pose.y, 1.5);
      }
      exploreState = {
        ...exploreState,
        state: "EXPLORING",
        enabled: true,
        frontiersCount: Math.max(1, exploreWaypoints.length - exploreStep),
        activeGoal: exploreWaypoints[Math.min(exploreStep, exploreWaypoints.length - 1)],
        reason: "正在探索未知区域",
      };
      emitExploreStatus(exploreState);
      if (exploreTimer) clearInterval(exploreTimer);
      exploreTimer = setInterval(() => {
        if (exploreStep >= exploreWaypoints.length) {
          data = new Int8Array(fullData);
          fakeMap.data = data;
          mapListeners.forEach((cb) => cb({ info: fakeMap.info, data: new Int8Array(data) }));
          emitPath([]);
          exploreState = {
            ...exploreState,
            state: "COMPLETED",
            enabled: false,
            frontiersCount: 0,
            activeGoal: null,
            visitedGoals: exploreWaypoints.length,
            reason: "房间前沿已全部扫描完成",
          };
          stopExploreTimer(null, null);
          emitExploreStatus(exploreState);
          return;
        }
        const target = exploreWaypoints[exploreStep];
        const dx = target.x - pose.x;
        const dy = target.y - pose.y;
        const dist = Math.hypot(dx, dy);
        emitPath([{ x: pose.x, y: pose.y }, target]);
        if (dist <= 0.3) {
          pose = { x: target.x, y: target.y, yaw: Math.atan2(dy, dx) };
          exploreStep += 1;
          exploreState.visitedGoals = exploreStep;
        } else {
          const stepM = Math.min(0.45, dist);
          pose = {
            x: pose.x + (dx / dist) * stepM,
            y: pose.y + (dy / dist) * stepM,
            yaw: Math.atan2(dy, dx),
          };
        }
        revealAround(pose.x, pose.y, 1.85);
        emitPose("slam");
        exploreState = {
          ...exploreState,
          state: "EXPLORING",
          enabled: true,
          frontiersCount: Math.max(0, exploreWaypoints.length - exploreStep),
          activeGoal: exploreStep < exploreWaypoints.length ? exploreWaypoints[exploreStep] : null,
          reason: `正在前往前沿点 (${target.x.toFixed(1)}, ${target.y.toFixed(1)})`,
        };
        emitExploreStatus(exploreState);
      }, 450);
    },
    saveMapOnRobot(mapName, cb) {
      setTimeout(() => {
        if (cb) {
          cb({
            ok: true,
            mapName,
            yamlPath: `mock/maps/${mapName}.yaml`,
            pgmPath: `mock/maps/${mapName}.pgm`,
            error: null,
          });
        }
      }, 150);
    },
    publishBoxes() {}, // the mock robot drives straight lines; nothing to avoid with
    sendGoal(x, y, yaw) {
      stopExploreTimer("PAUSED", "手动设目标，暂停自动扫图");
      stopGoalAnimation();
      goalId = `mock-${++goalCount}`;
      emitStatus(GOAL_STATUS.EXECUTING);
      // A goal on a wall (or outside the room) has no path: like the real
      // planner, publish no /plan, keep trying for a while, then abort.
      const col = Math.floor(x / resolution);
      const row = Math.floor(y / resolution);
      const blocked = col < 0 || row < 0 || col >= width || row >= height || data[row * width + col] >= 65;
      if (blocked) {
        failTimer = setTimeout(() => {
          failTimer = null;
          emitStatus(GOAL_STATUS.ABORTED);
        }, 6000);
        return;
      }
      const start = { ...pose };
      emitPath([{ x: start.x, y: start.y }, { x, y }]);
      const steps = 15;
      let step = 0;
      goalAnimation = setInterval(() => {
        step += 1;
        const t = step / steps;
        pose = { x: start.x + (x - start.x) * t, y: start.y + (y - start.y) * t, yaw };
        emitPose();
        if (step >= steps) {
          stopGoalAnimation();
          emitStatus(GOAL_STATUS.SUCCEEDED);
        }
      }, 100);
    },
    setPose(x, y, yaw) {
      stopExploreTimer("PAUSED", "重定位后暂停自动扫图");
      stopGoalAnimation();
      pose = { x, y, yaw };
      emitPose();
    },
    jog(vx, wz) {
      this.stopJog();
      jogTimer = setInterval(() => {
        const dt = JOG_PUBLISH_INTERVAL_MS / 1000;
        pose = {
          x: pose.x + vx * Math.cos(pose.yaw) * dt,
          y: pose.y + vx * Math.sin(pose.yaw) * dt,
          yaw: pose.yaw + wz * dt,
        };
        emitPose();
      }, JOG_PUBLISH_INTERVAL_MS);
    },
    stopJog() {
      if (jogTimer) {
        clearInterval(jogTimer);
        jogTimer = null;
      }
    },
    cancel(callback) {
      stopExploreTimer("PAUSED", "已取消目标");
      stopGoalAnimation();
      emitStatus(GOAL_STATUS.CANCELED);
      emitPath([]);
      if (callback) callback({ goals_canceling: [] });
    },
  };
}

/**
 * Real robot, via rosbridge + roslibjs.
 * @param {string} url e.g. "ws://192.168.1.171:9090"
 */
function createRosBridge(url) {
  const ros = new ROSLIB.Ros({ url });
  const poseListeners = [];
  const mapListeners = [];
  const pathListeners = [];
  const statusListeners = [];
  const connectionListeners = [];
  const exploreStatusListeners = [];
  let lastSlamPoseAt = 0;

  ros.on("connection", () => connectionListeners.forEach((cb) => cb(true)));
  ros.on("close", () => connectionListeners.forEach((cb) => cb(false)));
  ros.on("error", () => connectionListeners.forEach((cb) => cb(false)));

  // --- telemetry (SLAM /pose + AMCL /amcl_pose + live /map) ---------------
  const handlePose = (message, source) => {
    const now = Date.now();
    if (source === "slam") {
      lastSlamPoseAt = now;
    } else if (now - lastSlamPoseAt < 2000) {
      return;
    }
    const p = message.pose.pose;
    const yaw = 2 * Math.atan2(p.orientation.z, p.orientation.w);
    poseListeners.forEach((cb) => cb({ x: p.position.x, y: p.position.y, yaw, source }));
  };

  const slamPoseTopic = new ROSLIB.Topic({
    ros,
    name: "/pose",
    messageType: "geometry_msgs/PoseWithCovarianceStamped",
    throttle_rate: 200,
  });
  slamPoseTopic.subscribe((msg) => handlePose(msg, "slam"));

  const poseTopic = new ROSLIB.Topic({
    ros,
    name: "/amcl_pose",
    messageType: "geometry_msgs/PoseWithCovarianceStamped",
    throttle_rate: 200,
  });
  poseTopic.subscribe((msg) => handlePose(msg, "amcl"));

  // Keep /map live (throttled) so both static AMCL maps and expanding SLAM maps stream cleanly.
  const mapTopic = new ROSLIB.Topic({
    ros,
    name: "/map",
    messageType: "nav_msgs/OccupancyGrid",
    throttle_rate: 1500,
  });
  mapTopic.subscribe((message) => {
    mapListeners.forEach((cb) => cb(message));
  });

  const planTopic = new ROSLIB.Topic({ ros, name: "/plan", messageType: "nav_msgs/Path", throttle_rate: 1000 });
  planTopic.subscribe((message) => {
    const path = message.poses.map((p) => ({ x: p.pose.position.x, y: p.pose.position.y }));
    pathListeners.forEach((cb) => cb(path));
  });

  const goalStatusTopic = new ROSLIB.Topic({
    ros,
    name: "/navigate_to_pose/_action/status",
    messageType: "action_msgs/GoalStatusArray",
  });
  goalStatusTopic.subscribe((message) => {
    const latest = latestGoalStatus(message.status_list);
    if (latest) statusListeners.forEach((cb) => cb(latest));
  });

  const exploreStatusTopic = new ROSLIB.Topic({
    ros,
    name: "/agv/explore/status",
    messageType: "std_msgs/String",
    throttle_rate: 500,
  });
  exploreStatusTopic.subscribe((message) => {
    try {
      const parsed = JSON.parse(message.data);
      exploreStatusListeners.forEach((cb) => cb(parsed));
    } catch (_) {}
  });

  // Robot mode switch (fleet <-> mapping_slam), owned by the robot-side mode manager.
  const controlModeListeners = [];
  const controlModeTopic = new ROSLIB.Topic({ ros, name: "/agv/control_mode", messageType: "std_msgs/String" });
  controlModeTopic.subscribe((message) => {
    try {
      const parsed = JSON.parse(message.data);
      controlModeListeners.forEach((cb) => cb(parsed));
    } catch (_) {}
  });
  const mappingModeService = new ROSLIB.Service({ ros, name: "/agv/mapping_mode", serviceType: "std_srvs/srv/SetBool" });

  const exploreEnableTopic = new ROSLIB.Topic({
    ros,
    name: "/agv/explore/enable",
    messageType: "std_msgs/Bool",
  });
  const saveMapRequestTopic = new ROSLIB.Topic({
    ros,
    name: "/agv/save_map/request",
    messageType: "std_msgs/String",
  });
  const saveMapResultTopic = new ROSLIB.Topic({
    ros,
    name: "/agv/save_map/result",
    messageType: "std_msgs/String",
  });
  const pendingSaveCallbacks = [];
  saveMapResultTopic.subscribe((message) => {
    try {
      const parsed = JSON.parse(message.data);
      while (pendingSaveCallbacks.length) {
        const fn = pendingSaveCallbacks.shift();
        fn(parsed);
      }
    } catch (_) {}
  });

  // --- publishers / services (Phase 2 + 3) --------------------------------
  const cmdVelTopic = new ROSLIB.Topic({ ros, name: "/cmd_vel", messageType: "geometry_msgs/Twist" });
  const goalTopic = new ROSLIB.Topic({ ros, name: "/goal_pose", messageType: "geometry_msgs/PoseStamped" });
  const initialPoseTopic = new ROSLIB.Topic({
    ros,
    name: "/initialpose",
    messageType: "geometry_msgs/PoseWithCovarianceStamped",
  });
  const boxesTopic = new ROSLIB.Topic({
    ros,
    name: "/object_boxes",
    messageType: "std_msgs/Float32MultiArray",
    latch: true,
  });
  const cancelService = new ROSLIB.Service({
    ros,
    name: "/navigate_to_pose/_action/cancel_goal",
    serviceType: "action_msgs/srv/CancelGoal",
  });

  function twist(vx, wz) {
    return new ROSLIB.Message({
      linear: { x: vx, y: 0, z: 0 },
      angular: { x: 0, y: 0, z: wz },
    });
  }

  cmdVelTopic.advertise();
  goalTopic.advertise();
  initialPoseTopic.advertise();
  boxesTopic.advertise();
  exploreEnableTopic.advertise();
  saveMapRequestTopic.advertise();

  const zeroStampHeader = () => ({ stamp: { sec: 0, nanosec: 0 }, frame_id: "map" });

  let jogTimer = null;

  function stopJog() {
    if (jogTimer) {
      clearInterval(jogTimer);
      jogTimer = null;
    }
    for (let i = 0; i < JOG_STOP_REPEATS; i++) {
      cmdVelTopic.publish(twist(0, 0));
    }
  }

  return {
    onPose(cb) {
      poseListeners.push(cb);
    },
    onMap(cb) {
      mapListeners.push(cb);
    },
    onConnectionChange(cb) {
      connectionListeners.push(cb);
    },
    onPath(cb) {
      pathListeners.push(cb);
    },
    onGoalStatus(cb) {
      statusListeners.push(cb);
    },
    onExploreStatus(cb) {
      exploreStatusListeners.push(cb);
    },
    setExploreEnabled(enabled) {
      exploreEnableTopic.publish(new ROSLIB.Message({ data: Boolean(enabled) }));
    },
    onControlMode(cb) {
      controlModeListeners.push(cb);
    },
    // cb({success, message}); success=false also when the robot has no mode manager yet.
    setMappingMode(enabled, cb) {
      mappingModeService.callService(
        new ROSLIB.ServiceRequest({ data: Boolean(enabled) }),
        (res) => cb && cb({ success: Boolean(res.success), message: res.message || "" }),
        (error) => cb && cb({ success: false, message: `车端未提供 /agv/mapping_mode：${error}` }),
      );
    },
    saveMapOnRobot(mapName, cb) {
      let settled = false;
      const done = (res) => {
        if (settled) return;
        settled = true;
        if (cb) cb(res);
      };
      const timer = setTimeout(() => {
        done({ ok: false, mapName, error: "车端未启动 agv_map_saver 或响应超时 (15s)" });
      }, 15000);
      pendingSaveCallbacks.push((res) => {
        clearTimeout(timer);
        done(res);
      });
      saveMapRequestTopic.publish(new ROSLIB.Message({ data: String(mapName || "") }));
    },
    publishBoxes(rects) {
      boxesTopic.publish(new ROSLIB.Message({ layout: { dim: [], data_offset: 0 }, data: rects }));
    },
    sendGoal(x, y, yaw) {
      goalTopic.publish(
        new ROSLIB.Message({
          header: zeroStampHeader(),
          pose: { position: { x, y, z: 0 }, orientation: quaternionFromYaw(yaw) },
        }),
      );
    },
    setPose(x, y, yaw) {
      initialPoseTopic.publish(
        new ROSLIB.Message({
          header: zeroStampHeader(),
          pose: {
            pose: { position: { x, y, z: 0 }, orientation: quaternionFromYaw(yaw) },
            covariance: initialPoseCovariance(),
          },
        }),
      );
    },
    jog(vx, wz) {
      stopJog(); // clears any previous hold, and zeroes before re-arming
      // Ramp from zero toward the target each tick instead of stepping
      // straight to it -- kills the lurch at jog start. Stopping stays
      // immediate (stopJog publishes hard zeros): ramp-up is comfort,
      // ramp-down would be a safety regression.
      let currentVx = 0;
      let currentWz = 0;
      const dt = JOG_PUBLISH_INTERVAL_MS / 1000;
      const tick = () => {
        currentVx = rampToward(currentVx, vx, JOG_ACCEL_LINEAR * dt);
        currentWz = rampToward(currentWz, wz, JOG_ACCEL_ANGULAR * dt);
        cmdVelTopic.publish(twist(currentVx, currentWz));
      };
      tick(); // publish immediately, don't wait 100ms
      jogTimer = setInterval(tick, JOG_PUBLISH_INTERVAL_MS);
    },
    stopJog,
    cancel(callback) {
      // All-zero uuid = cancel every active goal.
      cancelService.callService(
        new ROSLIB.ServiceRequest({
          goal_info: { goal_id: { uuid: new Array(16).fill(0) }, stamp: { sec: 0, nanosec: 0 } },
        }),
        (result) => callback && callback(result),
        (error) => callback && callback(null, error),
      );
    },
  };
}
