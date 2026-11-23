const test = require('node:test');
const assert = require('node:assert/strict');
require('../portal-i18n-en.js');
const i18n = require('../portal-i18n.js');
const { missing } = require('../tools/i18n-check.cjs');

test('every Chinese UI string in the portal source has an English entry', () => {
  const rows = missing();
  assert.deepEqual(rows.map((r) => `${r.files.join(',')}: ${r.text}`), []);
});

test('exact strings translate and keep surrounding whitespace', () => {
  assert.equal(i18n.toEnglish('运行总览'), 'Overview');
  assert.equal(i18n.toEnglish('  搬运任务\n'), '  Transport tasks\n');
});

test('composed strings translate piece by piece and keep dynamic values', () => {
  assert.equal(i18n.toEnglish('前往 P-4'), 'Go to P-4');
  assert.equal(i18n.toEnglish('目的站与车辆报告起点相同，请选择其他目的站。'), "Destination equals the vehicle's reported start; choose another destination.");
  const mixed = i18n.toEnglish('LAB-01 · 等待通行');
  assert.equal(mixed, 'LAB-01 · Waiting for traffic');
});

test('wrapped HTML text matches its single-line dictionary key', () => {
  assert.equal(i18n.toEnglish('防碰撞净空、车辆外廓、转弯和实地\n          调试需单独检查。'), 'Collision clearance, vehicle outline, turning and on-site commissioning need separate checks.');
});

test('text without Chinese is left alone in English mode', () => {
  assert.equal(i18n.toEnglish('LAB-02'), 'LAB-02');
  assert.equal(i18n.toEnglish('0.05 m/s'), '0.05 m/s');
});

test('protected site names stay intact in English mode without partial-word mangling', () => {
  i18n.setProtectedTerms(['西路口', '二车停车位', '充电工位', '待料缓冲位']);
  try {
    assert.equal(i18n.toEnglish('等待 LAB-02 通过 西路口 路口'), 'Waiting for LAB-02 to pass 西路口 crossing');
    assert.equal(i18n.toEnglish('前往 二车停车位'), 'Go to 二车停车位');
    assert.equal(i18n.toEnglish('在 待料缓冲位 等待确认：取货'), 'At 待料缓冲位 waiting for confirmation: pickup');
    assert.equal(i18n.toEnglish('LAB-01：在 待料缓冲位 等待操作员确认'), 'LAB-01: At 待料缓冲位 waiting for operator confirmation');
    assert.equal(i18n.toEnglish('充电工位'), '充电工位');
  } finally {
    i18n.setProtectedTerms([]);
  }
});

test('Chinese mode translates English leftovers but leaves ids and Chinese alone', () => {
  assert.equal(i18n.toChinese('Points'), '点位');
  assert.equal(i18n.toChinese('Zoom in'), '放大');
  assert.equal(
    i18n.toChinese('Live feedback is\n          unavailable. Last reported positions may be out of date.'),
    '实时反馈不可用，最后报告的位置可能已过期。',
  );
  assert.equal(i18n.toChinese('3 reported'), '3 台已报告');
  assert.equal(i18n.toChinese('LAB-01'), 'LAB-01');
  assert.equal(i18n.toChinese('运行总览'), '运行总览');
});
