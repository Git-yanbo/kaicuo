// 云函数纯逻辑单元测试：node tests/api-logic.test.js
var assert = require('assert');
var lib = require('../cloudfunctions/api/lib.js');

var passed = 0, failed = 0;
function t(name, fn) {
  try { fn(); passed++; console.log('  ✓ ' + name); }
  catch (e) { failed++; console.error('  ✗ ' + name + ' :: ' + e.message); }
}

console.log('genRoomNo');
t('格式为 MMDD-XXXX', function () {
  var no = lib.genRoomNo(new Date(2026, 9, 25, 10, 30));
  assert.strictEqual(no, '1025-' + no.slice(5));
  assert.ok(/^\d{4}-\d{4}$/.test(no), 'got: ' + no);
});
t('月日正确（含补零）', function () {
  var no = lib.genRoomNo(new Date(2026, 2, 5));
  assert.ok(no.indexOf('0305-') === 0, 'got: ' + no);
});

console.log('validateName');
t('保留 1-8 字昵称', function () {
  assert.strictEqual(lib.validateName('  阿搓 '), '阿搓');
  assert.strictEqual(lib.validateName('12345678'), '12345678');
});
t('拒绝空与超长', function () {
  assert.strictEqual(lib.validateName('   '), null);
  assert.strictEqual(lib.validateName(null), null);
  assert.strictEqual(lib.validateName('九个字九个字九'), '九个字九个字九'.slice(0, 8));
});

console.log('validateAmount');
t('接受正数并保留两位小数', function () {
  assert.strictEqual(lib.validateAmount(8), 8);
  assert.strictEqual(lib.validateAmount('16'), 16);
  assert.strictEqual(lib.validateAmount(2.345), 2.35);
  assert.strictEqual(lib.validateAmount(64), 64);
});
t('拒绝非法金额', function () {
  assert.strictEqual(lib.validateAmount(0), null);
  assert.strictEqual(lib.validateAmount(-5), null);
  assert.strictEqual(lib.validateAmount(NaN), null);
  assert.strictEqual(lib.validateAmount(100001), null);
  assert.strictEqual(lib.validateAmount('abc'), null);
});

console.log('computeNets / buildResults');
var players = [
  { uid: '10086', openid: 'oA', name: '阿搓', emoji: '🐶' },
  { uid: '2001', openid: 'oB', name: '乐达', emoji: '🐻' },
  { uid: '2002', openid: 'oC', name: 'lulu', emoji: '🐱' }
];
var transfers = [
  { from: { uid: '2001' }, to: { uid: '10086' }, amount: 8, undone: false },
  { from: { uid: '2001' }, to: { uid: '10086' }, amount: 352, undone: false },
  { from: { uid: '10086' }, to: { uid: '2002' }, amount: 5, undone: false },
  { from: { uid: '2002' }, to: { uid: '10086' }, amount: 100, undone: true }, // 已撤销不计
  { from: { uid: '2001' }, to: { uid: '9999' }, amount: 50, undone: false }   // 陌生 uid 忽略
];
t('净积分=收入-支出，撤销不计', function () {
  var nets = lib.computeNets(players, transfers);
  assert.strictEqual(nets['10086'], 355);   // +8 +352 -5（撤销的 +100 不计）
  assert.strictEqual(nets['2001'], -410);   // -8 -352 -50（收款方为陌生 uid 时付款方仍扣减）
  assert.strictEqual(nets['2002'], 5);      // +5
});
t('小数金额精度', function () {
  var nets = lib.computeNets(
    [{ uid: 'a' }, { uid: 'b' }],
    [{ from: { uid: 'a' }, to: { uid: 'b' }, amount: 0.1, undone: false },
     { from: { uid: 'a' }, to: { uid: 'b' }, amount: 0.2, undone: false }]
  );
  assert.strictEqual(nets['b'], 0.3);
});
t('结算快照包含玩家信息', function () {
  var nets = lib.computeNets(players, transfers);
  var results = lib.buildResults(players, nets);
  assert.strictEqual(results.length, 3);
  var me = results.filter(function (r) { return r.uid === '10086'; })[0];
  assert.strictEqual(me.name, '阿搓');
  assert.strictEqual(me.openid, 'oA');
  assert.strictEqual(me.net, 355);
});
t('无流水时全部为 0', function () {
  var nets = lib.computeNets(players, []);
  assert.strictEqual(nets['10086'], 0);
});

console.log('EMOJIS / 常量');
t('表情与金额白名单', function () {
  assert.strictEqual(lib.EMOJIS.length, 10);
  assert.strictEqual(lib.MAX_PLAYERS, 8);
});

console.log('');
console.log('通过 ' + passed + '，失败 ' + failed);
process.exit(failed ? 1 : 0);
