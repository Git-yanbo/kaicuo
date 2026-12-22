function pad(n) { return (n < 10 ? '0' : '') + n; }

function fmtAmt(n) {
  n = Math.round(n * 100) / 100;
  return Number.isInteger(n) ? String(n) : String(n);
}

function fmtNet(n) {
  if (n > 0) return '+' + fmtAmt(n);
  if (n < 0) return fmtAmt(n);
  return '0';
}

function netCls(n) {
  if (n > 0) return 'pos';
  if (n < 0) return 'neg';
  return 'zero';
}

function timeShort(ts) {
  var d = new Date(ts), n = new Date();
  var hm = pad(d.getHours()) + ':' + pad(d.getMinutes());
  return d.toDateString() === n.toDateString() ? '今天 ' + hm : pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + ' ' + hm;
}

function timeLong(ts) {
  var d = new Date(ts);
  return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds());
}

function timeHms(ts) {
  var d = new Date(ts);
  return pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds());
}

function dateCn(ts) {
  var d = new Date(ts);
  return (d.getMonth() + 1) + '月' + d.getDate() + '日';
}

// 汇总净积分（与云函数 lib.computeNets 保持一致）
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

var EMOJIS = ['🐶', '🐱', '🦊', '🐻', '🐰', '🐼', '🐯', '🦁', '🐵', '🐸'];
var AMOUNTS = [2, 4, 8, 16, 32, 64];

module.exports = {
  EMOJIS: EMOJIS,
  AMOUNTS: AMOUNTS,
  pad: pad,
  fmtAmt: fmtAmt,
  fmtNet: fmtNet,
  netCls: netCls,
  timeShort: timeShort,
  timeLong: timeLong,
  timeHms: timeHms,
  dateCn: dateCn,
  computeNets: computeNets
};
