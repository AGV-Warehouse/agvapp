const { test } = require('node:test');
const assert = require('node:assert/strict');
const CallUI = require('../src/pages/call/call-ui.js');
const AnalyticsUI = require('../src/pages/events/analytics-ui.js');

test('stationStatusView identifies waiting robot, incoming orders, queue and occupancy', () => {
  const view = CallUI.stationStatusView('S-STAGE', {
    robots: [
      { id: 'AGV-01', location: 'S-STAGE', stationWork: { needsOperator: true, station: 'S-STAGE', kind: 'pick' } },
      { id: 'AGV-02', location: 'S-OTHER' },
    ],
    orders: [
      { name: 'o1', state: 'BEING_PROCESSED', processingVehicle: 'AGV-02', destinations: [{ locationName: 'S-STAGE' }] },
      { name: 'o2', state: 'FINISHED', destinations: [{ locationName: 'S-STAGE' }] },
    ],
    queue: { queued: [{ id: 'q1', destination: 'S-STAGE' }] },
    occupancy: { 'S-STAGE': { occupied: true, loadId: 'BIN-1' } },
  });
  assert.equal(view.waitingRobot.id, 'AGV-01');
  assert.equal(view.incoming.length, 1);
  assert.equal(view.queuedHere.length, 1);
  assert.equal(view.occ.loadId, 'BIN-1');
});

test('FleetAnalyticsUI renders KPI cards, 6-state utilization bars and escapes names', () => {
  const html = AnalyticsUI.renderSummaryHTML({
    throughput: { total: 12, succeeded: 11, failed: 1, active: 0, queued: 2, successRatePercent: 91.7, avgDurationSeconds: 42.5 },
    utilization: {
      samples: 50,
      fleet: { driving: 60, working: 10, waiting: 5, charging: 5, error: 0, idle: 20 },
      byRobot: { 'AGV-<01>': { driving: 70, working: 10, waiting: 0, charging: 0, error: 0, idle: 20 } },
    },
    reliability: { alertsInWindow: 2, activeAlerts: 0, mtbfSeconds: 3600, mttrSeconds: 45, topFaults: [{ code: 'ROBOT_OFFLINE', count: 2 }] },
    bottlenecks: [{ station: 'S-<PACK>', taskHits: 9 }],
  });
  assert.match(html, /91\.7%/);
  assert.match(html, /42\.5 秒/);
  assert.match(html, /AGV-&lt;01&gt;/);
  assert.match(html, /S-&lt;PACK&gt;/);
  assert.doesNotMatch(html, /<01>|<PACK>/);
});
