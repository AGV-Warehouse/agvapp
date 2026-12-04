/* Standard frontend module catalog around the unified portal shell.
 * Mirrors Fleetserver's /api/v1/modules contract so every feature package and
 * control mode (SAFE vs UNSAFE_DIRECT) exposes uniform metadata and entry links.
 */
(function (root) {
  'use strict';

  const SAFETY_LABELS = {
    SAFE_SUPERVISED: '安全受控',
    SAFE_FLEET: '安全受控车队',
    READ_ONLY: '只读观测',
    SIM_ISOLATED: '隔离仿真',
    UNSAFE_DIRECT: '直连非受控（需先停调度桥）',
    UNSAFE_BENCH_ONLY: '仅限架空台架测试',
  };

  const DEFAULT_MODULES = [
    {
      id: 'core.dispatch',
      name: '调度核心与幂等账本',
      kind: 'core',
      safetyClass: 'SAFE_SUPERVISED',
      enabled: true,
      canDisable: false,
      clientEntry: 'index.html#/operations',
      mutuallyExclusiveWith: [],
      description: 'openTCS 7.5 调度内核、幂等命令账本与排队队列。',
    },
    {
      id: 'mode.fleet_safe',
      name: '安全受控车队模式',
      kind: 'control_mode',
      safetyClass: 'SAFE_SUPERVISED',
      enabled: true,
      canDisable: false,
      clientEntry: 'index.html#/operations',
      mutuallyExclusiveWith: ['mode.direct_rosbridge'],
      description: '经 openTCS + MQTT/TLS VDA 5050 + 车端 safety_state 门禁执行任务。',
    },
    {
      id: 'mode.direct_rosbridge',
      name: '单机直连与遥控模式 (rosbridge)',
      kind: 'control_mode',
      safetyClass: 'UNSAFE_DIRECT',
      enabled: true,
      canDisable: true,
      clientEntry: 'direct.html',
      mutuallyExclusiveWith: ['mode.fleet_safe'],
      description: '浏览器直连车端 rosbridge (:9090) 进行点动遥控与单机点图导航。',
    },
  ];

  class ModuleRegistry {
    constructor(initial) {
      this._map = new Map();
      for (const item of initial || DEFAULT_MODULES) this.register(item);
      this.kernel = { name: 'Fleetserver + openTCS', opentcsVersion: '7.5.0' };
    }

    register(spec) {
      if (!spec || !spec.id) return;
      this._map.set(spec.id, {
        mutuallyExclusiveWith: [],
        routes: [],
        ...spec,
      });
    }

    list() {
      return [...this._map.values()];
    }

    get(id) {
      return this._map.get(id) || null;
    }

    mergeBackend(payload) {
      if (!payload || typeof payload !== 'object') return this.list();
      if (payload.kernel && typeof payload.kernel === 'object') {
        this.kernel = { ...this.kernel, ...payload.kernel };
      }
      if (Array.isArray(payload.modules)) {
        for (const item of payload.modules) {
          if (!item || !item.id) continue;
          const prev = this._map.get(item.id) || {};
          this.register({ ...prev, ...item });
        }
      }
      return this.list();
    }
  }

  function safetyLabel(safetyClass) {
    return SAFETY_LABELS[String(safetyClass || '')] || String(safetyClass || '—');
  }

  const api = { ModuleRegistry, DEFAULT_MODULES, SAFETY_LABELS, safetyLabel };
  root.PortalModules = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(globalThis);
