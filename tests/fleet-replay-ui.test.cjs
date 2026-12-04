const test = require('node:test');
const assert = require('node:assert/strict');
const { Controller, svg2D } = require('../src/pages/events/fleet-replay-ui.js');

test('blackbox replay controller loads frames read-only, seeks timestamps and steps markers', async () => {
  const calls = [];
  const api = {
    async request(path, body) {
      calls.push({ path, body });
      if (path === 'recorder/status') {
        return { enabled: true, recording: true, frameCount: 3, markerCount: 2, dbBytes: 4096, retentionDays: 7, newestTsMs: 30000 };
      }
      if (path.startsWith('recorder/segments')) {
        return { segments: [{ startMs: 10000, endMs: 30000, frameCount: 3, durationSeconds: 20 }], markers: [] };
      }
      if (path.startsWith('recorder/frames')) {
        return {
          kind: 'FLEET_BLACKBOX_REPLAY',
          frames: [
            { id: 1, tsMs: 10000, modelHash: 'm1', active: true, state: { upstreamOnline: true, robots: [{ id: 'LAB-01', online: true, x: 1, y: 2 }], orders: [], alerts: [] } },
            { id: 2, tsMs: 20000, modelHash: 'm1', active: true, state: { upstreamOnline: true, robots: [{ id: 'LAB-01', online: true, x: 3, y: 2 }], orders: [], alerts: [] } },
            { id: 3, tsMs: 30000, modelHash: 'm1', active: false, state: { upstreamOnline: true, robots: [{ id: 'LAB-01', online: true, x: 5, y: 2 }], orders: [], alerts: [] } },
          ],
          models: {
            m1: {
              model: { points: [{ id: 'P-1', x: 1, y: 2 }, { id: 'P-2', x: 5, y: 2 }], paths: [{ id: 'R-1', source: 'P-1', target: 'P-2' }], stations: [{ id: 'S-1', label: '工位A', x: 5, y: 2 }] },
              scene: { site: { x: 0, y: 0, width: 10, depth: 6 }, walls: [{ start: { x: 0, y: 6 }, end: { x: 10, y: 6 }, thickness: 0.2, height: 2.5 }], obstacles: [], workcells: [] },
            },
          },
          markers: [
            { id: 1, tsMs: 10000, kind: 'ORDER_STARTED', severity: 'info', summary: 'LAB-01 开始任务' },
            { id: 2, tsMs: 20000, kind: 'ALERT_RAISED', severity: 'alert', summary: 'LAB-01：电量低' },
          ],
        };
      }
      throw new Error('Unexpected ' + path);
    },
  };

  const c = new Controller(api);
  await c.refresh('1h');
  assert.ok(calls.every((entry) => entry.body === undefined), 'replay must never POST');
  assert.equal(c.frames.length, 3);
  assert.equal(c.index, 2);

  c.seekTs(11000);
  assert.equal(c.index, 0);
  c.stepMarker(1);
  assert.equal(c.index, 1);
  c.stepMarker(-1);
  assert.equal(c.index, 0);

  const svg = svg2D(c.currentFrame(), c.currentBundle());
  assert.match(svg, /LAB-01/);
  assert.match(svg, /工位A/);
  assert.match(svg, /<line/);
});
