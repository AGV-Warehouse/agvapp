# `agvapp` 模块化前端架构与修改指南

`agvapp` 采用 **Core 内核共享服务 + `src/pages/*` 独立功能包 + `UNSAFE_DIRECT` 物理隔离页** 结构，方便单独调试、增量改版或禁用模块而不污染主门户。

---

## 一、目录边界（Core vs Pages）

```text
agvapp/
├── src/core/                        [Core] 跨页面共享核心
│   └── module-registry.js           模块清单与安全等级映射（对接 /api/v1/modules）
├── fleet-api.js                     [Core] 版本化控制信封 + 请求持久化账本 + 404清理门控
├── portal-state.js / portal-update.js / portal-i18n*.js  [Core] 导航态、SW版本钉扎与中英文切换
│
├── src/pages/                       [Packages] 按工作区拆分的功能包，每包均含 module.json
│   ├── operations/module.json       运行总览（2D/3D 实时监控与接管）
│   ├── missions/module.json         任务派发与阻塞排障
│   ├── maps/module.json             ROS 地图工作区 & 含车辆 openTCS 模型导出/直推
│   ├── simulation/module.json       固定隔离仿真环境管理
│   ├── events/module.json           回执审计、2D/3D 黑匣子回放与 KPI/OEE
│   ├── call/module.json             工位扫码一键呼叫极简终端 (call.html)
│   └── direct/                      [UNSAFE_DIRECT] 单机直连与自动扫图包 (direct.html)
│       ├── module.json              包契约（safetyClass=UNSAFE_DIRECT，与车队调度互斥）
│       ├── bridge.js                rosbridge (:9090) + 离线探索模拟 (?ros=mock)
│       ├── map.js                   占据栅格渲染、像素↔米坐标转换与墙/障碍分类
│       ├── direct-app.js            点动 WASD、急停、自动探索控制、YAML+PNG 导出与上传
│       └── direct.css               紧凑 57px 顶栏 + 响应式控制台样式
│
├── tools/
│   ├── check-modules.cjs            校验所有 module.json 唯一性及 web-assets.json 登记
│   ├── i18n-check.cjs               确保所有中文 UI 文案都有英文对应字典
│   └── serve_direct.py              零依赖纯 HTTP 直连启动器（绕开 HTTPS 拦截明文 ws://）
└── tests/*.test.cjs                 Node 原生单元测试（430+ 用例）
```

---

## 二、常见功能修改入口（Where to Edit）

| 想改什么 | 修改哪个文件 |
|---|---|
| 主门户 6 工作区布局、表格、模块面板 | [index.html](file:///c:/Users/pytho/Desktop/agv/agvapp/index.html)、[app.js](file:///c:/Users/pytho/Desktop/agv/agvapp/app.js)、[styles.css](file:///c:/Users/pytho/Desktop/agv/agvapp/styles.css) |
| 订单/回执接口、404 本地清理门控 | [fleet-api.js](file:///c:/Users/pytho/Desktop/agv/agvapp/fleet-api.js)、[command-receipts.js](file:///c:/Users/pytho/Desktop/agv/agvapp/command-receipts.js) |
| ROS 地图编辑、含车辆导出、Hub 发布 | [editor.html](file:///c:/Users/pytho/Desktop/agv/agvapp/editor.html)、[editor.js](file:///c:/Users/pytho/Desktop/agv/agvapp/editor.js) |
| 单机直连 / SLAM 自动扫图 UI 与点动参数 | [direct.html](file:///c:/Users/pytho/Desktop/agv/agvapp/direct.html)、[src/pages/direct/direct-app.js](file:///c:/Users/pytho/Desktop/agv/agvapp/src/pages/direct/direct-app.js)、[src/pages/direct/bridge.js](file:///c:/Users/pytho/Desktop/agv/agvapp/src/pages/direct/bridge.js) |
| 英文翻译词条 | [portal-i18n-en.js](file:///c:/Users/pytho/Desktop/agv/agvapp/portal-i18n-en.js) |

---

## 三、新增功能包（Package Recipe）与发布自检

1. 新建 `src/pages/<pkg_name>/module.json`（包含 `id`、`name`、`category`、`safetyClass`、`entry`、`assets`）。
2. 将所有新增静态文件路径按字母顺序加入 [web-assets.json](file:///c:/Users/pytho/Desktop/agv/agvapp/web-assets.json)。
3. 在 `agvapp/` 运行全套门禁：
   ```bash
   node tools/check-modules.cjs
   node tools/i18n-check.cjs
   node --test tests/*.test.cjs
   ```
4. 实车直连调试（HTTP 明文 `ws://` 必用）：
   ```bash
   python3 tools/serve_direct.py --robot-ip 192.168.1.171
   ```
