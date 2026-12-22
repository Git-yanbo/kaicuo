// 云函数纯逻辑，独立成文件便于本地单元测试
var EMOJIS = ['🐶', '🐱', '🦊', '🐻', '🐰', '🐼', '🐯', '🦁', '🐵', '🐸'];
var MAX_AMOUNT = 100000;
var MAX_PLAYERS = 8;

function pad(n) { return (n < 10 ? '0' : '') + n; }

// 房号：月日-四位随机数，如 1025-6834
function genRoomNo(now) {
  var d = now instanceof Date ? now : new Date();
  var mm = pad(d.getMonth() + 1);
  var dd = pad(d.getDate());
  var r = Math.floor(1000 + Math.random() * 9000);
  return mm + dd + '-' + r;
}

// 昵称：1-8 个字符
function validateName(v) {
  if (typeof v !== 'string') return null;
  var s = v.trim().slice(0, 8);
  return s.length ? s : null;
}

// 金额：大于 0，不超过 100000，保留两位小数
function validateAmount(v) {
  var n = typeof v === 'number' ? v : parseFloat(v);
  if (!isFinite(n) || n <= 0 || n > MAX_AMOUNT) return null;
  return Math.round(n * 100) / 100;
}

// 汇总净积分：撤销的不计
function computeNets(players, transfers) {
  var nets = {};
  (players || []).forEach(function (p) { nets[p.uid] = 0; });
  (transfers || []).forEach(function (t) {
    if (t.undone) return;
    if (nets[t.from.uid] !== undefined) nets[t.from.uid] -= t.amount;
    if (nets[t.to.uid] !== undefined) nets[t.to.uid] += t.amount;
  });
  Object.keys(nets).forEach(function (k) { nets[k] = Math.round(nets[k] * 100) / 100; });
  return nets;
}

// 结算快照：写进房间文档，历史记录直接使用
function buildResults(players, nets) {
  return (players || []).map(function (p) {
    return { uid: p.uid, openid: p.openid, name: p.name, emoji: p.emoji, avatar: p.avatar || '', net: nets[p.uid] || 0 };
  });
}

module.exports = {
  EMOJIS: EMOJIS,
  MAX_AMOUNT: MAX_AMOUNT,
  MAX_PLAYERS: MAX_PLAYERS,
  pad: pad,
  genRoomNo: genRoomNo,
  validateName: validateName,
  validateAmount: validateAmount,
  computeNets: computeNets,
  buildResults: buildResults
};
