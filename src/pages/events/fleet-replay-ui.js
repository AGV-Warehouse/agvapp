/*
 * Always-on server blackbox replay UI (read-only).
 * Replays recorded fleet snapshots (virtual or real AGVs) in 2D SVG or 3D Three.js
 * using the exact historical plant model and 3D scene geometry captured at that time.
 */
(function (root) {
  'use strict';

  const esc = (v) =>
    String(v ?? '').replace(
      /[&<>"']/g,
      (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
    );
  const finite = Number.isFinite;
  const pad = (n) => String(n).padStart(2, '0');
  const formatTs = (ms) => {
    if (!finite(ms)) return '—';
    const d = new Date(ms);
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
  };
  const formatBytes = (bytes) => {
    if (!finite(bytes) || bytes < 0) return '—';
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  };

  function framePoses(state) {
    return (state?.robots || [])
      .filter((r) => finite(r.x) && finite(r.y))
      .map((r) => ({ id: r.id, x: r.x, y: r.y, yaw: finite(r.yaw) ? r.yaw : null }));
  }

  function svg2D(frame, bundle) {
    const model = bundle?.model || { points: [], paths: [], stations: [] };
    const scene = bundle?.scene || null;
    const state = frame?.state || { robots: [], orders: [] };
    const pts = new Map(
      [...(model.points || []), ...(model.stations || [])]
        .filter((p) => p && finite(p.x) && finite(p.y))
        .map((p) => [p.id, p]),
    );
    const all = [...pts.values(), ...framePoses(state)];
    if (scene?.site) {
      all.push(
        { x: scene.site.x, y: scene.site.y },
        { x: scene.site.x + scene.site.width, y: scene.site.y + scene.site.depth },
      );
    }
    if (!all.length) {
      return '<p class="blackbox-empty">当前时刻未包含可绘制的地图或车辆坐标。</p>';
    }
    const xs = all.map((p) => p.x);
    const ys = all.map((p) => p.y);
    const minX = Math.min(...xs) - 0.8;
    const maxX = Math.max(...xs) + 0.8;
    const minY = Math.min(...ys) - 0.8;
    const maxY = Math.max(...ys) + 0.8;
    const w = Math.max(2, maxX - minX);
    const h = Math.max(2, maxY - minY);
    const sw = Math.max(w, h) * 0.004;

    const siteRect = scene?.site
      ? `<rect x="${scene.site.x}" y="${-(scene.site.y + scene.site.depth)}" width="${scene.site.width}" height="${scene.site.depth}" fill="#f5f8fc" stroke="#cbd6e6" stroke-width="${sw}"/>`
      : '';
    const walls = (scene?.walls || [])
      .map(
        (wl) =>
          `<line x1="${wl.start.x}" y1="${-wl.start.y}" x2="${wl.end.x}" y2="${-wl.end.y}" stroke="#5b6e87" stroke-width="${Math.max(sw * 1.2, wl.thickness || 0.15)}" stroke-linecap="square"/>`,
      )
      .join('');
    const obstacles = (scene?.obstacles || [])
      .map(
        (o) =>
          `<rect x="${o.x - o.width / 2}" y="${-o.y - o.depth / 2}" width="${o.width}" height="${o.depth}" transform="rotate(${-(o.yaw || 0) * 180 / Math.PI} ${o.x} ${-o.y})" fill="${o.templateId === 'bumper-v1' ? '#d48c28' : '#8fa3bd'}" opacity="0.72"/>`,
      )
      .join('');
    const paths = (model.paths || [])
      .map((p) => {
        const a = pts.get(p.source);
        const b = pts.get(p.target);
        return a && b
          ? `<line x1="${a.x}" y1="${-a.y}" x2="${b.x}" y2="${-b.y}" stroke="#b9c7da" stroke-width="${sw * 1.1}"/>`
          : '';
      })
      .join('');
    const stations = (model.stations || [])
      .filter((s) => finite(s.x) && finite(s.y))
      .map((s) => {
        const sz = Math.max(w, h) * 0.022;
        return `<g><rect x="${s.x - sz / 2}" y="${-s.y - sz / 2}" width="${sz}" height="${sz}" rx="${sz * 0.2}" fill="#e6f4ee" stroke="#4f9b80" stroke-width="${sw * 0.9}"/><text x="${s.x + sz * 0.8}" y="${-s.y + sz * 0.3}" font-size="${sz * 0.85}" fill="#4a5e78">${esc(s.label || s.name || s.id)}</text></g>`;
      })
      .join('');

    const palette = ['#2f6fe4', '#d97706', '#16a34a', '#9333ea', '#0891b2', '#dc2626'];
    const overlay = root.TrafficOverlay;
    const heldPaths = (state.robots || [])
      .map((r, idx) => {
        const color = palette[idx % palette.length];
        const heldSet = new Set(r.allocated || []);
        const heldLines = (model.paths || [])
          .filter((p) => heldSet.has(p.id))
          .map((p) => {
            const a = pts.get(p.source);
            const b = pts.get(p.target);
            return a && b
              ? `<line x1="${a.x}" y1="${-a.y}" x2="${b.x}" y2="${-b.y}" stroke="${color}" stroke-width="${sw * 3.5}" opacity="0.28" stroke-linecap="round"/>`
              : '';
          })
          .join('');
        const steps = overlay ? overlay.remainingRoute(r, state.orders || []) : [];
        const routeLines = steps
          .map((st) => {
            const a = pts.get(st.from);
            const b = pts.get(st.to);
            return a && b
              ? `<line x1="${a.x}" y1="${-a.y}" x2="${b.x}" y2="${-b.y}" stroke="${color}" stroke-width="${sw * 1.6}" stroke-dasharray="${sw * 3} ${sw * 2}"/>`
              : '';
          })
          .join('');
        return heldLines + routeLines;
      })
      .join('');

    const vehicles = (state.robots || [])
      .filter((r) => finite(r.x) && finite(r.y))
      .map((r, idx) => {
        const color = r.online ? palette[idx % palette.length] : '#94a3b8';
        const rSz = Math.max(w, h) * 0.024;
        const rot = finite(r.yaw) ? -(r.yaw * 180) / Math.PI : 0;
        return `<g transform="translate(${r.x} ${-r.y})"><g transform="rotate(${rot})"><rect x="${-rSz * 0.85}" y="${-rSz * 0.65}" width="${rSz * 1.7}" height="${rSz * 1.3}" rx="${rSz * 0.3}" fill="${color}" stroke="#fff" stroke-width="${sw * 0.8}"/></g><text x="0" y="${-rSz * 0.95}" text-anchor="middle" font-size="${rSz * 0.95}" font-weight="600" fill="#1e2f49">${esc(r.id)}</text></g>`;
      })
      .join('');

    return `<svg class="blackbox-svg" viewBox="${minX} ${-maxY} ${w} ${h}" role="img" aria-label="全时段历史录像二维回放，非实时">${siteRect}${walls}${obstacles}${paths}${heldPaths}${stations}${vehicles}</svg>`;
  }

  class Controller {
    constructor(api, onChange = () => {}) {
      this.api = api;
      this.onChange = onChange;
      this.status = null;
      this.segments = [];
      this.markers = [];
      this.frames = [];
      this.models = {};
      this.index = 0;
      this.playing = false;
      this.speed = 1;
      this.mode = '2d';
      this.rangeKey = '1h';
      this.markerFilter = 'all';
      this.windowFromMs = null;
      this.windowToMs = null;
      this.authRequired = false;
      this.loading = false;
      this.error = '';
    }

    emit() {
      this.onChange(this);
    }

    currentFrame() {
      return this.frames[this.index] || null;
    }

    currentBundle() {
      const f = this.currentFrame();
      return f?.modelHash ? this.models[f.modelHash] || null : null;
    }

    filteredMarkers() {
      if (this.markerFilter === 'all') return this.markers;
      return this.markers.filter((m) => {
        const k = String(m.kind || '');
        if (this.markerFilter === 'alert') return k.includes('ALERT') || k.includes('ERROR');
        if (this.markerFilter === 'order') return k.includes('ORDER');
        if (this.markerFilter === 'link') return k.includes('OFFLINE') || k.includes('UPSTREAM') || k.includes('PAUSED');
        return true;
      });
    }

    exportUrl(format = 'jsonl') {
      const base = String(this.api.apiBase || '/api/v1/').replace(/\/?$/, '/');
      const params = new URLSearchParams({ format });
      if (Number.isFinite(this.windowFromMs)) params.set('from_ms', String(Math.floor(this.windowFromMs)));
      if (Number.isFinite(this.windowToMs)) params.set('to_ms', String(Math.floor(this.windowToMs)));
      return `${base}recorder/export?${params.toString()}`;
    }

    async refresh(rangeKey = this.rangeKey) {
      this.rangeKey = rangeKey;
      this.loading = true;
      this.error = '';
      this.authRequired = false;
      this.playing = false;
      this.emit();
      try {
        const status = await this.api.request('recorder/status');
        this.status = status;
        const nowMs = status?.newestTsMs || Date.now();
        const spans = { '15m': 15 * 60e3, '1h': 3600e3, '24h': 24 * 3600e3, all: null };
        const span = spans[rangeKey];
        this.windowFromMs = span ? Math.max(0, Math.floor(nowMs - span)) : null;
        this.windowToMs = span ? Math.floor(nowMs) : null;
        const fromParam = span ? `?from_ms=${this.windowFromMs}&to_ms=${this.windowToMs}` : '';
        const [segData, frameData] = await Promise.all([
          this.api.request('recorder/segments' + fromParam),
          this.api.request('recorder/frames' + (fromParam ? `${fromParam}&limit=600` : '?limit=600')),
        ]);
        this.segments = segData?.segments || [];
        this.markers = frameData?.markers || segData?.markers || [];
        this.frames = frameData?.frames || [];
        this.models = frameData?.models || {};
        this.index = this.frames.length ? this.frames.length - 1 : 0;
      } catch (e) {
        if (e.status === 401 || e.status === 403) {
          this.authRequired = true;
          this.error = '请先登录后查看或导出全时段黑匣子录像。';
        } else {
          this.error = '无法读取服务器黑匣子录像：' + (e.message || '请稍后重试');
        }
      } finally {
        this.loading = false;
        this.emit();
      }
    }

    async loadWindow(fromMs, toMs) {
      this.loading = true;
      this.error = '';
      this.authRequired = false;
      this.playing = false;
      this.windowFromMs = Math.floor(fromMs);
      this.windowToMs = Math.floor(toMs);
      this.emit();
      try {
        const data = await this.api.request(
          `recorder/frames?from_ms=${this.windowFromMs}&to_ms=${this.windowToMs}&limit=600`,
        );
        this.frames = data?.frames || [];
        this.models = data?.models || {};
        this.markers = data?.markers || this.markers;
        this.index = 0;
      } catch (e) {
        if (e.status === 401 || e.status === 403) {
          this.authRequired = true;
          this.error = '请先登录后查看或导出全时段黑匣子录像。';
        } else {
          this.error = '读取该时段录像失败：' + (e.message || '请稍后重试');
        }
      } finally {
        this.loading = false;
        this.emit();
      }
    }

    seekIndex(idx) {
      if (!this.frames.length) return;
      this.index = Math.max(0, Math.min(this.frames.length - 1, Math.round(Number(idx) || 0)));
      this.emit();
    }

    seekTs(tsMs) {
      if (!this.frames.length) return;
      let best = 0;
      let bestDiff = Infinity;
      for (let i = 0; i < this.frames.length; i += 1) {
        const diff = Math.abs(this.frames[i].tsMs - tsMs);
        if (diff < bestDiff) {
          bestDiff = diff;
          best = i;
        }
      }
      this.playing = false;
      this.seekIndex(best);
    }

    stepMarker(direction) {
      const cur = this.currentFrame();
      if (!cur || !this.markers.length) return;
      const sorted = [...this.markers].sort((a, b) => a.tsMs - b.tsMs);
      const target =
        direction > 0
          ? sorted.find((m) => m.tsMs > cur.tsMs + 50)
          : [...sorted].reverse().find((m) => m.tsMs < cur.tsMs - 50);
      if (target) this.seekTs(target.tsMs);
    }

    togglePlay() {
      if (!this.frames.length) return;
      if (!this.playing && this.index >= this.frames.length - 1) this.index = 0;
      this.playing = !this.playing;
      this.emit();
    }

    advance(elapsedMs) {
      if (!this.playing || this.frames.length < 2) return;
      const cur = this.frames[this.index];
      const targetTs = cur.tsMs + elapsedMs * this.speed;
      let next = this.index;
      while (next + 1 < this.frames.length && this.frames[next + 1].tsMs <= targetTs) {
        next += 1;
      }
      if (next === this.index && this.index + 1 < this.frames.length) {
        // Advance at least one frame if timestamps are far apart (idle heartbeat gap)
        if (this.frames[this.index + 1].tsMs - cur.tsMs > 4000) next = this.index + 1;
      }
      if (next !== this.index) {
        this.index = next;
        if (this.index >= this.frames.length - 1) this.playing = false;
        this.emit();
      }
    }
  }

  function mount(container, api) {
    if (!container) return null;
    let map3d = null;
    let map3dHost = null;
    let map3dLoading = false;
    let wallMode = 'semi';
    let lastTick = Date.now();
    let visible = false;
    let loadedOnce = false;

    const controller = new Controller(api, () => render());

    function dispose3d() {
      map3d?.dispose?.();
      map3d = null;
      map3dHost = null;
    }

    function sync3d() {
      const host = container.querySelector('[data-bb-3d-host]');
      if (!host || controller.mode !== '3d') {
        dispose3d();
        return;
      }
      if (map3d && map3dHost !== host) dispose3d();
      const frame = controller.currentFrame();
      const bundle = controller.currentBundle();
      if (!frame) return;
      const renderNow = () => {
        if (!map3d) return;
        const state = frame.state || {};
        map3d.update(
          root.Map3D.describe({
            model: bundle?.model || { points: [], paths: [], stations: [] },
            scene: bundle?.scene || null,
            robots: state.robots || [],
            orders: state.orders || [],
            poses: framePoses(state),
            traffic: root.TrafficOverlay,
            context: { model: bundle?.model },
          }),
        );
      };
      if (map3d) {
        renderNow();
        return;
      }
      if (map3dLoading || !root.Map3D?.webglAvailable?.()) return;
      map3dLoading = true;
      root.Map3D.loadThree()
        .then(() => {
          map3dLoading = false;
          if (controller.mode !== '3d' || !container.contains(host)) return;
          map3dHost = host;
          map3d = root.Map3D.mount(host);
          map3d.setWallMode?.(wallMode);
          renderNow();
        })
        .catch(() => {
          map3dLoading = false;
        });
    }

    function updateStageOnly() {
      const frame = controller.currentFrame();
      const bundle = controller.currentBundle();
      const seek = container.querySelector('[data-bb-seek]');
      if (seek && root.document?.activeElement !== seek) seek.value = String(controller.index);
      const clock = container.querySelector('[data-bb-clock]');
      if (clock) {
        clock.textContent = frame
          ? `${formatTs(frame.tsMs)} · 第 ${controller.index + 1} / ${controller.frames.length} 帧`
          : '无录像帧';
      }
      const playBtn = container.querySelector('[data-bb-play]');
      if (playBtn) playBtn.textContent = controller.playing ? '暂停' : '播放';
      if (controller.mode === '2d') {
        const host2d = container.querySelector('[data-bb-2d-host]');
        if (host2d) host2d.innerHTML = frame ? svg2D(frame, bundle) : '<p class="blackbox-empty">当前时段暂无录像帧。</p>';
      } else {
        sync3d();
      }
      const snap = container.querySelector('[data-bb-snapshot]');
      if (snap) snap.innerHTML = snapshotHTML(frame);
    }

    function snapshotHTML(frame) {
      if (!frame) return '<p class="blackbox-empty">请选择时段查看历史状态。</p>';
      const s = frame.state || {};
      const robots = (s.robots || [])
        .map(
          (r) =>
            `<li><strong>${esc(r.id)}</strong><span>${esc(r.online ? r.status || 'IDLE' : '离线')} · ${esc(r.location || '—')} · ${r.battery != null ? esc(r.battery) + '%' : '—'}</span></li>`,
        )
        .join('');
      const alerts = (s.alerts || [])
        .filter((a) => a.active !== false)
        .map((a) => `<li class="is-alert">${esc(a.vehicle ? a.vehicle + '：' : '')}${esc(a.title || a.code)}</li>`)
        .join('');
      return `
        <p class="blackbox-meta">调度状态：${s.upstreamOnline ? '已连接' : '连接中断'} · 活动订单 ${(s.orders || []).filter((o) => !['FINISHED', 'FAILED', 'WITHDRAWN'].includes(o.state)).length} · 排队 ${s.queue?.queued?.length || 0}</p>
        <h4>车辆快照（${(s.robots || []).length}）</h4>
        <ul class="blackbox-mini-list">${robots || '<li>当时无车辆报告</li>'}</ul>
        ${alerts ? `<h4>当时告警</h4><ul class="blackbox-mini-list">${alerts}</ul>` : ''}`;
    }

    let renderedSignature = '';
    function render() {
      const sig = JSON.stringify([
        controller.loading,
        controller.error,
        controller.authRequired,
        controller.rangeKey,
        controller.markerFilter,
        controller.mode,
        wallMode,
        controller.speed,
        controller.frames.length,
        controller.segments.length,
        controller.markers.length,
        controller.status?.frameCount,
      ]);
      if (sig === renderedSignature && container.querySelector('[data-bb-seek]')) {
        updateStageOnly();
        return;
      }
      renderedSignature = sig;
      const st = controller.status;
      const frame = controller.currentFrame();
      const visibleMarkers = controller.filteredMarkers();
      const rangeLabels = [
        ['15m', '最近 15 分钟'],
        ['1h', '最近 1 小时'],
        ['24h', '最近 24 小时'],
        ['all', '全部录像'],
      ];
      container.innerHTML = `
        <section class="blackbox-replay" aria-label="全时段黑匣子回放">
          <div class="blackbox-banner" role="status">历史录像回放 · 非实时 · 只读（此视图不发送任何控制指令，不修改当前运行状态）</div>
          <div class="blackbox-header">
            <div>
              <h2>全时段黑匣子回放</h2>
              <p class="blackbox-status">${
                st
                  ? `${st.recording ? '持续录制中' : st.enabled ? '录像服务已就绪' : '录制已停用'} · 已记录 ${st.frameCount} 帧 · ${st.markerCount} 个关键事件 · 占用 ${formatBytes(st.dbBytes)}（保留 ${st.retentionDays} 天）`
                  : controller.authRequired
                    ? '需要登录后读取服务器录像。'
                    : '等待读取录像机状态…'
              }</p>
            </div>
            <div class="blackbox-range-bar">
              ${rangeLabels
                .map(
                  ([k, label]) =>
                    `<button type="button" class="button button-small" data-bb-range="${k}" aria-pressed="${controller.rangeKey === k}" ${controller.loading ? 'disabled' : ''}>${label}</button>`,
                )
                .join('')}
              <button type="button" class="button button-small" data-bb-refresh ${controller.loading ? 'disabled' : ''}>刷新录像</button>
              <a class="button button-small" data-bb-export href="${esc(controller.exportUrl('jsonl'))}" download ${!controller.frames.length || controller.authRequired ? 'aria-disabled="true"' : ''}>导出 JSONL</a>
            </div>
          </div>
          ${controller.error ? `<p class="release-error" role="alert">${esc(controller.error)}</p>` : ''}
          ${controller.loading ? '<p class="blackbox-empty" role="status">正在读取历史录像帧…</p>' : ''}
          <div class="blackbox-controls">
            <button type="button" class="button button-primary button-small" data-bb-play ${!controller.frames.length ? 'disabled' : ''}>${controller.playing ? '暂停' : '播放'}</button>
            <button type="button" class="button button-small" data-bb-step="-1" ${!controller.frames.length ? 'disabled' : ''}>上一帧</button>
            <button type="button" class="button button-small" data-bb-step="1" ${!controller.frames.length ? 'disabled' : ''}>下一帧</button>
            <button type="button" class="button button-small" data-bb-marker="-1" ${!visibleMarkers.length ? 'disabled' : ''}>上一事件</button>
            <button type="button" class="button button-small" data-bb-marker="1" ${!visibleMarkers.length ? 'disabled' : ''}>下一事件</button>
            <label class="blackbox-speed">倍速
              <select data-bb-speed aria-label="黑匣子回放倍速">
                ${[0.5, 1, 2, 4, 8].map((v) => `<option value="${v}" ${controller.speed === v ? 'selected' : ''}>${v}×</option>`).join('')}
              </select>
            </label>
            <div class="blackbox-mode-toggle" role="group" aria-label="回放维度">
              <button type="button" class="button button-small" data-bb-mode="2d" aria-pressed="${controller.mode === '2d'}">2D 回放</button>
              <button type="button" class="button button-small" data-bb-mode="3d" aria-pressed="${controller.mode === '3d'}">3D 回放</button>
            </div>
            ${
              controller.mode === '3d'
                ? `<button type="button" class="button button-small" data-bb-walls>${({ semi: '墙体：半透', solid: '墙体：实体', hidden: '墙体：隐藏' })[wallMode]}</button>`
                : ''
            }
            <label class="blackbox-seek">
              <span data-bb-clock>${frame ? `${formatTs(frame.tsMs)} · 第 ${controller.index + 1} / ${controller.frames.length} 帧` : '无录像帧'}</span>
              <input type="range" data-bb-seek min="0" max="${Math.max(0, controller.frames.length - 1)}" step="1" value="${controller.index}" ${!controller.frames.length ? 'disabled' : ''}>
            </label>
          </div>
          <div class="blackbox-stage">
            <div class="blackbox-viewport">
              <div data-bb-2d-host ${controller.mode === '2d' ? '' : 'hidden'}></div>
              <div class="blackbox-3d-host" data-bb-3d-host ${controller.mode === '3d' ? '' : 'hidden'}></div>
            </div>
            <aside class="blackbox-side">
              <div class="blackbox-card" data-bb-snapshot></div>
              <div class="blackbox-card">
                <div class="blackbox-card-head">
                  <h4>关键事件跳转（${visibleMarkers.length}）</h4>
                  <select data-bb-marker-filter aria-label="筛选关键事件">
                    <option value="all" ${controller.markerFilter === 'all' ? 'selected' : ''}>全部事件</option>
                    <option value="alert" ${controller.markerFilter === 'alert' ? 'selected' : ''}>仅告警</option>
                    <option value="order" ${controller.markerFilter === 'order' ? 'selected' : ''}>仅订单</option>
                    <option value="link" ${controller.markerFilter === 'link' ? 'selected' : ''}>连接与暂停</option>
                  </select>
                </div>
                <ol class="blackbox-markers">${
                  visibleMarkers
                    .slice(-20)
                    .reverse()
                    .map(
                      (m) =>
                        `<li><button type="button" class="blackbox-marker-btn tone-${esc(m.severity)}" data-bb-seek-ts="${m.tsMs}"><time>${esc(formatTs(m.tsMs).slice(11))}</time><span>${esc(m.summary)}</span></button></li>`,
                    )
                    .join('') || '<li class="blackbox-empty">当前时段无关键事件标记</li>'
                }</ol>
              </div>
              <div class="blackbox-card">
                <h4>已录时段（${controller.segments.length}）</h4>
                <ol class="blackbox-markers">${
                  controller.segments
                    .slice(0, 8)
                    .map(
                      (seg) =>
                        `<li><button type="button" class="blackbox-marker-btn" data-bb-seg="${seg.startMs}:${seg.endMs}"><time>${esc(formatTs(seg.startMs).slice(5))}</time><span>${seg.frameCount} 帧 · ${seg.durationSeconds}s</span></button></li>`,
                    )
                    .join('') || '<li class="blackbox-empty">尚无录制时段</li>'
                }</ol>
              </div>
            </aside>
          </div>
        </section>`;

      container.querySelector('[data-bb-refresh]')?.addEventListener('click', () => void controller.refresh());
      container.querySelectorAll('[data-bb-range]').forEach((b) =>
        b.addEventListener('click', () => void controller.refresh(b.dataset.bbRange)),
      );
      container.querySelector('[data-bb-play]')?.addEventListener('click', () => controller.togglePlay());
      container.querySelectorAll('[data-bb-step]').forEach((b) =>
        b.addEventListener('click', () => {
          controller.playing = false;
          controller.seekIndex(controller.index + Number(b.dataset.bbStep));
        }),
      );
      container.querySelectorAll('[data-bb-marker]').forEach((b) =>
        b.addEventListener('click', () => controller.stepMarker(Number(b.dataset.bbMarker))),
      );
      container.querySelector('[data-bb-marker-filter]')?.addEventListener('change', (e) => {
        controller.markerFilter = e.target.value || 'all';
        renderedSignature = '';
        render();
      });
      container.querySelector('[data-bb-export]')?.addEventListener('click', (e) => {
        if (e.currentTarget.getAttribute('aria-disabled') === 'true') e.preventDefault();
      });
      container.querySelector('[data-bb-speed]')?.addEventListener('change', (e) => {
        controller.speed = Number(e.target.value) || 1;
      });
      container.querySelectorAll('[data-bb-mode]').forEach((b) =>
        b.addEventListener('click', () => {
          controller.mode = b.dataset.bbMode === '3d' ? '3d' : '2d';
          if (controller.mode === '2d') dispose3d();
          renderedSignature = '';
          render();
        }),
      );
      container.querySelector('[data-bb-walls]')?.addEventListener('click', () => {
        wallMode = wallMode === 'semi' ? 'solid' : wallMode === 'solid' ? 'hidden' : 'semi';
        map3d?.setWallMode?.(wallMode);
        renderedSignature = '';
        render();
      });
      container.querySelector('[data-bb-seek]')?.addEventListener('input', (e) => {
        controller.playing = false;
        controller.seekIndex(Number(e.target.value));
      });
      container.querySelectorAll('[data-bb-seek-ts]').forEach((b) =>
        b.addEventListener('click', () => controller.seekTs(Number(b.dataset.bbSeekTs))),
      );
      container.querySelectorAll('[data-bb-seg]').forEach((b) =>
        b.addEventListener('click', () => {
          const [fromMs, toMs] = b.dataset.bbSeg.split(':').map(Number);
          void controller.loadWindow(fromMs, toMs);
        }),
      );
      updateStageOnly();
    }

    const timer = root.setInterval?.(() => {
      const now = Date.now();
      const dt = now - lastTick;
      lastTick = now;
      if (visible && controller.playing) controller.advance(dt);
    }, 200);

    render();
    return {
      controller,
      setVisible(next) {
        visible = Boolean(next);
        if (!visible) {
          controller.playing = false;
          dispose3d();
          return;
        }
        if (!loadedOnce || (controller.authRequired && api.authorized)) {
          loadedOnce = true;
          void controller.refresh();
        } else {
          updateStageOnly();
        }
      },
      refresh: () => controller.refresh(),
      destroy() {
        root.clearInterval?.(timer);
        dispose3d();
        container.replaceChildren();
      },
    };
  }

  const api = { Controller, mount, svg2D, framePoses };
  root.FleetReplayUI = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(globalThis);
