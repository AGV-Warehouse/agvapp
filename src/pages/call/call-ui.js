/* Mobile-first shop-floor station QR call terminal (/call.html?station=...). */
(function (root) {
  'use strict';

  function esc(value) {
    return String(value ?? '').replace(/[&<>"']/g, (c) => (
      { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
    ));
  }

  function stationStatusView(stationId, { robots = [], orders = [], queue = { queued: [] }, occupancy = {} } = {}) {
    const waitingRobot = robots.find(
      (r) => r.stationWork?.needsOperator && (r.stationWork.station === stationId || r.location === stationId),
    ) || null;
    const incoming = orders.filter((o) =>
      !['FINISHED', 'FAILED', 'UNROUTABLE', 'WITHDRAWN'].includes(String(o.state || '').toUpperCase()) &&
      (o.destinations || []).some((d) => d.locationName === stationId),
    );
    const queuedHere = (queue?.queued || []).filter(
      (q) => q.destination === stationId || (q.steps || []).some((s) => s.station === stationId),
    );
    const occ = occupancy[stationId] || null;
    return { waitingRobot, incoming, queuedHere, occ };
  }

  function bootCallPage() {
    if (typeof document === 'undefined' || !document.getElementById('callStationSelect')) return;
    const $ = (id) => document.getElementById(id);

    let layout = null;
    let model = null;
    let robots = [];
    let orders = [];
    let queue = { queued: [], recent: [] };
    let occupancy = {};
    let online = false;
    let busy = false;
    let selectedStation = new URLSearchParams(location.search).get('station') || '';
    let authMode = 'key';

    function showFeedback(text, isError = false) {
      const el = $('callFeedback');
      el.textContent = text;
      el.classList.toggle('is-error', isError);
      el.hidden = !text;
    }

    function allStations() {
      const items = new Map();
      for (const s of model?.stations || []) {
        items.set(s.id, { id: s.id, name: s.label || s.name || s.id, locked: s.locked === true });
      }
      for (const p of layout?.points || []) {
        const sid = p.destination || p.id;
        if (!items.has(sid)) items.set(sid, { id: sid, name: p.name || sid, locked: false });
      }
      return [...items.values()];
    }

    function render() {
      const stations = allStations();
      if (!selectedStation && stations.length) selectedStation = stations[0].id;
      const select = $('callStationSelect');
      const opts = stations.map((s) =>
        `<option value="${esc(s.id)}">${esc(s.name)}${s.locked ? '（已封锁）' : ''}</option>`,
      ).join('') || '<option value="">暂无可用工位</option>';
      if (select.innerHTML !== opts) select.innerHTML = opts;
      if (selectedStation && stations.some((s) => s.id === selectedStation)) select.value = selectedStation;

      const pill = $('callConnPill');
      pill.className = `connection-pill ${online ? 'connected' : 'disconnected'}`;
      pill.innerHTML = `<i></i><span>${online ? '已连接' : '连接中断'}</span>`;

      const writable = Boolean(api.authorized && api.portalRole !== 'viewer');
      $('callAuthBtn').textContent = api.authorized
        ? (api.portalUsername ? `${api.portalUsername}` : '已登录')
        : '登录';
      $('callLogoutBtn').hidden = !api.authorized;

      const cur = stations.find((s) => s.id === selectedStation);
      const locked = cur?.locked === true;
      const info = stationStatusView(selectedStation, { robots, orders, queue, occupancy });

      const occBadge = $('callOccupancyBadge');
      if (locked) {
        occBadge.textContent = '工位已封锁';
        occBadge.className = 'status-badge alert';
      } else if (info.occ?.occupied === true) {
        occBadge.textContent = info.occ.loadId ? `有料框 · ${info.occ.loadId}` : '料框已到位';
        occBadge.className = 'status-badge warn';
      } else if (info.occ?.occupied === false) {
        occBadge.textContent = '工位空置';
        occBadge.className = 'status-badge online';
      } else {
        occBadge.textContent = '状态未申报';
        occBadge.className = 'status-badge';
      }

      const lines = [];
      if (info.waitingRobot) {
        lines.push(`<p class="call-alert-row"><strong>${esc(info.waitingRobot.id)}</strong> 已停靠本工位，请完成装卸后点击“确认装卸完成”。</p>`);
      }
      const stateLabel = (st) => ({
        BEING_PROCESSED: '执行中',
        ACTIVE: '执行中',
        DISPATCHABLE: '待派发',
        RAW: '待派发',
      }[String(st || '').toUpperCase()] || '进行中');
      for (const o of info.incoming) {
        const veh = o.processingVehicle || o.intendedVehicle || '待分配车辆';
        lines.push(`<p>执行中：<strong>${esc(veh)}</strong> 正在前往本工位（${esc(stateLabel(o.state))}）。</p>`);
      }
      if (info.queuedHere.length) {
        lines.push(`<p>排队中：本工位共有 <strong>${info.queuedHere.length}</strong> 个等待派发任务。</p>`);
      }
      if (!lines.length) {
        lines.push(`<p class="call-empty-msg">${online ? '当前无车辆前往本工位，可直接点击下方按钮呼叫。' : '等待与车队服务器恢复连接…'}</p>`);
      }
      $('callLiveStatus').innerHTML = lines.join('');

      const canCall = !busy && online && writable && Boolean(selectedStation) && !locked;
      $('callPickupBtn').disabled = !canCall;
      $('callDropBtn').disabled = !canCall;
      $('callConfirmBtn').disabled = !(!busy && online && writable && Boolean(info.waitingRobot));
      $('callConfirmHint').textContent = info.waitingRobot
        ? `车辆 ${info.waitingRobot.id} 正在等待确认放行`
        : '当前暂无车辆等待确认';
      $('callOccLoaded').disabled = !(!busy && writable && Boolean(selectedStation));
      $('callOccEmpty').disabled = !(!busy && writable && Boolean(selectedStation));
    }

    async function refreshOccupancy() {
      try {
        const res = await api.request('stations/occupancy');
        occupancy = res?.stations || {};
      } catch (_) {}
      render();
    }

    const api = new root.FleetAPI(
      (state) => {
        robots = state.robots || [];
        orders = state.orders || [];
        if (state.queue) queue = state.queue;
        online = Boolean(state.upstreamOnline);
        render();
      },
      (conn) => {
        online = Boolean(conn);
        render();
      },
      () => render(),
    );

    async function runAction(fn) {
      if (busy) return;
      busy = true;
      render();
      try {
        await fn();
      } catch (err) {
        showFeedback(err.message || '操作失败', true);
      } finally {
        busy = false;
        render();
      }
    }

    async function dispatchCall(actionKind) {
      const station = selectedStation;
      const supportsTransport = api.capabilities?.commands?.includes('create_transport_order');
      if (supportsTransport) {
        const res = await api.transport({
          steps: [{ station, action: actionKind }],
          whenBusy: 'queue',
          requestId: api.id(),
        });
        showFeedback(res?.queued
          ? `已加入排队（第 ${res.position || '?'} 位），工位空出后自动派出。`
          : `呼叫已受理（${actionKind === 'pick' ? '取料' : '送料'}），请等待车辆到达。`);
      } else {
        const firstIdle = robots.find((r) => r.online && !r.stale && !r.paused && !r.task) || robots[0];
        if (!firstIdle) throw new Error('当前没有可用车辆。');
        const point = (layout?.points || []).find((p) => p.destination === station || p.id === station);
        const res = await api.order({
          robotId: firstIdle.id,
          to: point?.id || station,
          whenBusy: 'queue',
          requestId: api.id(),
        });
        showFeedback(res?.queued ? `已排队（第 ${res.position || '?'} 位）。` : `已派发 ${firstIdle.id} 前往本工位。`);
      }
    }

    $('callStationSelect').addEventListener('change', (e) => {
      selectedStation = e.target.value;
      const url = new URL(location.href);
      if (selectedStation) url.searchParams.set('station', selectedStation);
      history.replaceState(null, '', url.href);
      render();
    });
    $('callPickupBtn').addEventListener('click', () => runAction(() => dispatchCall('pick')));
    $('callDropBtn').addEventListener('click', () => runAction(() => dispatchCall('drop')));
    $('callConfirmBtn').addEventListener('click', () => runAction(async () => {
      const info = stationStatusView(selectedStation, { robots, orders, queue, occupancy });
      if (!info.waitingRobot) throw new Error('当前无车辆等待确认。');
      await api.confirmStation(info.waitingRobot.id);
      showFeedback(`已确认 ${info.waitingRobot.id} 装卸完成。`);
    }));
    $('callOccLoaded').addEventListener('click', () => runAction(async () => {
      await api.request(`stations/${encodeURIComponent(selectedStation)}/occupancy`, { occupied: true, source: 'call-pda' }, { method: 'PUT' });
      await refreshOccupancy();
      showFeedback('已更新状态：料框已到位。');
    }));
    $('callOccEmpty').addEventListener('click', () => runAction(async () => {
      await api.request(`stations/${encodeURIComponent(selectedStation)}/occupancy`, { occupied: false, source: 'call-pda' }, { method: 'PUT' });
      await refreshOccupancy();
      showFeedback('已更新状态：工位空置。');
    }));

    function setAuthMode(mode) {
      authMode = mode === 'account' ? 'account' : 'key';
      $('callModeKey').setAttribute('aria-selected', String(authMode === 'key'));
      $('callModeAccount').setAttribute('aria-selected', String(authMode === 'account'));
      $('callKeyBox').hidden = authMode !== 'key';
      $('callAccountBox').hidden = authMode !== 'account';
      $('callKeyInput').required = authMode === 'key';
      $('callUserInput').required = authMode === 'account';
      $('callPassInput').required = authMode === 'account';
    }
    $('callModeKey').addEventListener('click', () => setAuthMode('key'));
    $('callModeAccount').addEventListener('click', () => setAuthMode('account'));
    $('callAuthBtn').addEventListener('click', () => {
      $('callAuthError').hidden = true;
      $('callAuthDialog').showModal();
    });
    $('callAuthClose').addEventListener('click', () => $('callAuthDialog').close());
    $('callLogoutBtn').addEventListener('click', async () => {
      await api.logoutPortal();
      $('callAuthDialog').close();
      render();
    });
    $('callAuthForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      $('callAuthError').hidden = true;
      try {
        if (authMode === 'account') {
          await api.loginCredentials($('callUserInput').value.trim(), $('callPassInput').value);
        } else {
          await api.loginPortal($('callKeyInput').value.trim());
        }
        $('callKeyInput').value = '';
        $('callPassInput').value = '';
        $('callAuthDialog').close();
        showFeedback('终端登录成功，可以发起工位呼叫。');
        render();
      } catch (err) {
        $('callAuthError').textContent = err.message || '登录失败';
        $('callAuthError').hidden = false;
      }
    });

    (async () => {
      try {
        await api.watchPortalSession();
        layout = await api.start();
        try { model = await api.model(); } catch (_) {}
        await refreshOccupancy();
        setInterval(refreshOccupancy, 10000);
      } catch (err) {
        showFeedback('初始化失败：' + (err.message || ''), true);
      }
      render();
    })();
  }

  const exported = { stationStatusView, bootCallPage };
  if (typeof module === 'object' && module.exports) module.exports = exported;
  else {
    root.CallStationUI = exported;
    bootCallPage();
  }
})(globalThis);
