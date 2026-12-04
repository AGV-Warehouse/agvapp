/* Lazy-loaded Industrial KPI & OEE Analytics dashboard inside #/events. */
(function (root) {
  'use strict';

  const STATE_META = [
    ['driving', '行驶中', '#386ae8'],
    ['working', '工位作业', '#7c5cdb'],
    ['waiting', '等待/暂停', '#e09a2b'],
    ['charging', '充电中', '#1f9d6c'],
    ['error', '异常/离线', '#d64545'],
    ['idle', '空闲待命', '#cbd5e1'],
  ];

  function esc(value) {
    return String(value ?? '').replace(/[&<>"']/g, (c) => (
      { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
    ));
  }

  function fmtDur(seconds) {
    if (!Number.isFinite(seconds)) return '—';
    if (seconds < 60) return `${seconds.toFixed(1)} 秒`;
    if (seconds < 3600) return `${(seconds / 60).toFixed(1)} 分钟`;
    return `${(seconds / 3600).toFixed(1)} 小时`;
  }

  function barHTML(dist) {
    const segs = STATE_META
      .map(([key, label, color]) => {
        const pct = Number(dist?.[key] || 0);
        if (pct <= 0) return '';
        return `<span class="kpi-bar-seg" style="width:${pct}%;background:${color}" title="${esc(label)} ${pct}%"></span>`;
      })
      .join('');
    return `<div class="kpi-stacked-bar">${segs || '<span class="kpi-bar-seg" style="width:100%;background:#e2e8f0"></span>'}</div>`;
  }

  function renderSummaryHTML(data) {
    const tp = data.throughput || {};
    const rel = data.reliability || {};
    const util = data.utilization || {};
    const legend = STATE_META.map(([, label, color]) =>
      `<span><i style="background:${color}"></i>${esc(label)}</span>`,
    ).join('');

    const robotRows = Object.entries(util.byRobot || {}).map(([rid, dist]) =>
      `<div class="kpi-robot-row"><strong>${esc(rid)}</strong>${barHTML(dist)}<small>行驶 ${dist.driving ?? 0}% · 作业 ${dist.working ?? 0}% · 空闲 ${dist.idle ?? 0}%</small></div>`,
    ).join('') || '<p class="kpi-empty">所选时间窗口内暂无车辆采样。</p>';

    const bottlenecks = (data.bottlenecks || []).map((b) =>
      `<li><span>${esc(b.station)}</span><b>${b.taskHits} 次</b></li>`,
    ).join('') || '<li class="kpi-empty">暂无工位拥堵记录</li>';

    const faults = (rel.topFaults || []).map((f) =>
      `<li><span>${esc(f.code)}</span><b>${f.count} 次</b></li>`,
    ).join('') || '<li class="kpi-empty">所选窗口无告警记录</li>';

    return `
      <div class="kpi-cards">
        <div class="kpi-card"><span>总任务数</span><strong>${tp.total ?? 0}</strong><small>完成 ${tp.succeeded ?? 0} · 失败 ${tp.failed ?? 0} · 排队 ${tp.queued ?? 0}</small></div>
        <div class="kpi-card"><span>任务成功率</span><strong>${tp.successRatePercent == null ? '—' : tp.successRatePercent + '%'}</strong><small>进行中 ${tp.active ?? 0} 单</small></div>
        <div class="kpi-card"><span>平均任务耗时</span><strong>${fmtDur(tp.avgDurationSeconds)}</strong><small>按已完成订单统计</small></div>
        <div class="kpi-card"><span>MTBF / MTTR</span><strong>${fmtDur(rel.mtbfSeconds)}</strong><small>平均恢复 ${fmtDur(rel.mttrSeconds)} · 窗口告警 ${rel.alertsInWindow ?? 0} 次</small></div>
      </div>
      <div class="kpi-panel">
        <div class="kpi-panel-head">
          <h4>车队 6 态稼动率（采样 ${util.samples ?? 0} 帧）</h4>
          <div class="kpi-legend">${legend}</div>
        </div>
        ${barHTML(util.fleet || {})}
        <div class="kpi-robot-list">${robotRows}</div>
      </div>
      <div class="kpi-split">
        <div class="kpi-panel"><h4>热点/瓶颈工位</h4><ul class="kpi-rank-list">${bottlenecks}</ul></div>
        <div class="kpi-panel"><h4>高频故障与告警码</h4><ul class="kpi-rank-list">${faults}</ul></div>
      </div>
    `;
  }

  function mount(container, api) {
    let visible = false;
    let windowKey = 'shift';
    let loading = false;
    let error = '';
    let data = null;

    function exportUrl() {
      return new URL(`analytics/export.csv?window=${encodeURIComponent(windowKey)}`, api.apiBase).href;
    }

    function render() {
      const windows = [
        ['1h', '近 1 小时'],
        ['shift', '本班 8 小时'],
        ['24h', '近 24 小时'],
        ['7d', '近 7 天'],
      ];
      const buttons = windows.map(([k, label]) =>
        `<button type="button" class="button button-small" data-kpi-window="${k}" aria-pressed="${String(windowKey === k)}">${label}</button>`,
      ).join('');
      const body = !api.authorized
        ? '<p class="kpi-empty">登录后可查看车队 KPI / OEE 效率分析与报表导出。</p>'
        : loading && !data
          ? '<p class="kpi-empty">正在聚合车队运行指标…</p>'
          : error
            ? `<p class="kpi-empty">${esc(error)}</p>`
            : data
              ? renderSummaryHTML(data)
              : '<p class="kpi-empty">暂无统计数据。</p>';

      container.innerHTML = `
        <div class="kpi-workspace">
          <div class="kpi-toolbar">
            <div class="kpi-windows" role="group" aria-label="统计时间窗口">${buttons}</div>
            <div class="kpi-toolbar-right">
              <button type="button" class="button button-small" data-kpi-refresh ${loading ? 'disabled' : ''}>刷新指标</button>
              ${api.authorized ? `<a class="button button-small" href="${esc(exportUrl())}" download>导出 KPI CSV</a>` : ''}
            </div>
          </div>
          ${body}
        </div>
      `;
      container.querySelectorAll?.('[data-kpi-window]')?.forEach((btn) => {
        btn.onclick = () => {
          windowKey = btn.dataset.kpiWindow || 'shift';
          void refresh();
        };
      });
      const refBtn = container.querySelector?.('[data-kpi-refresh]');
      if (refBtn) refBtn.onclick = () => void refresh();
    }

    async function refresh() {
      if (!visible) return;
      if (!api.authorized) {
        data = null;
        error = '';
        render();
        return;
      }
      loading = true;
      error = '';
      render();
      try {
        data = await api.request(`analytics/summary?window=${encodeURIComponent(windowKey)}`);
      } catch (err) {
        error = err.status === 401 || err.status === 403
          ? '请先登录操作员或查看账号以读取效率分析数据。'
          : `指标读取失败：${err.message || ''}`;
      } finally {
        loading = false;
        render();
      }
    }

    return {
      setVisible(next) {
        const changed = visible !== Boolean(next);
        visible = Boolean(next);
        if (visible && (changed || !data)) void refresh();
        else render();
      },
      refresh,
      destroy() {
        visible = false;
      },
    };
  }

  const exported = { mount, renderSummaryHTML, STATE_META };
  if (typeof module === 'object' && module.exports) module.exports = exported;
  else root.FleetAnalyticsUI = exported;
})(globalThis);
