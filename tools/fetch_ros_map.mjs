#!/usr/bin/env node
// Usage: node tools/fetch_ros_map.mjs ws://<robot-ip>:9090 out.json  (then: python tools/preview_p0.py --map out.json)
const ws = new WebSocket(process.argv[2] || "ws://192.168.1.171:9090");
const out = process.argv[3];
const t = setTimeout(() => { console.log("TIMEOUT"); process.exit(2); }, 20000);
ws.onopen = () => {
  ws.send(JSON.stringify({ op: "call_service", id: "topics", service: "/rosapi/topics" }));
  ws.send(JSON.stringify({ op: "subscribe", id: "map", topic: "/map", type: "nav_msgs/OccupancyGrid", throttle_rate: 0, queue_length: 1 }));
};
ws.onerror = e => { console.log("WS ERROR", e.message || e); process.exit(1); };
let gotTopics = false, gotMap = false;
ws.onmessage = async ev => {
  const m = JSON.parse(ev.data);
  if (m.op === "service_response" && m.id === "topics") {
    gotTopics = true;
    const v = m.values || {};
    (v.topics || []).forEach((n, i) => console.log("topic", n, v.types?.[i] || ""));
    if (!m.result) console.log("rosapi failed", JSON.stringify(m).slice(0, 300));
  }
  if (m.op === "publish" && m.topic === "/map") {
    gotMap = true;
    const { info, header } = m.msg;
    console.log("MAP", JSON.stringify({ frame: header.frame_id, ...info, cells: m.msg.data.length }));
    if (out) (await import("node:fs")).writeFileSync(out, JSON.stringify(m.msg));
  }
  if (gotTopics && gotMap) { clearTimeout(t); ws.close(); process.exit(0); }
};
