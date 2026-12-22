// 开搓 · 打牌记账 小程序云端接口
// 所有数据写入只经由此云函数，客户端仅有只读权限（实时监听需要）
var cloud = require('wx-server-sdk');

// 纯逻辑内联（与 lib.js 同一份实现，lib.js 保留给本地单测；index.js 自包含，部署时不依赖额外文件）
var lib = (function () {
  var EMOJIS = ['🐶', '🐱', '🦊', '🐻', '🐰', '🐼', '🐯', '🦁', '🐵', '🐸'];
  var MAX_AMOUNT = 100000;
  var MAX_PLAYERS = 8;
  function pad(n) { return (n < 10 ? '0' : '') + n; }
  function genRoomNo(now) {
    var d = now instanceof Date ? now : new Date();
    var mm = pad(d.getMonth() + 1);
    var dd = pad(d.getDate());
    var r = Math.floor(1000 + Math.random() * 9000);
    return mm + dd + '-' + r;
  }
  function validateName(v) {
    if (typeof v !== 'string') return null;
    var s = v.trim().slice(0, 8);
    return s.length ? s : null;
  }
  function validateAmount(v) {
    var n = typeof v === 'number' ? v : parseFloat(v);
    if (!isFinite(n) || n <= 0 || n > MAX_AMOUNT) return null;
    return Math.round(n * 100) / 100;
  }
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
  function buildResults(players, nets) {
    return (players || []).map(function (p) {
      return { uid: p.uid, openid: p.openid, name: p.name, emoji: p.emoji, avatar: p.avatar || '', net: nets[p.uid] || 0 };
    });
  }
  return {
    EMOJIS: EMOJIS, MAX_AMOUNT: MAX_AMOUNT, MAX_PLAYERS: MAX_PLAYERS, pad: pad,
    genRoomNo: genRoomNo, validateName: validateName, validateAmount: validateAmount,
    computeNets: computeNets, buildResults: buildResults
  };
})();

cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });
var db = cloud.database();
var _ = db.command;

function ok(data) { return Object.assign({ ok: true }, data || {}); }
function fail(code, msg, data) { return Object.assign({ ok: false, code: code, msg: msg || '' }, data || {}); }

function roomBrief(r) { return { roomId: r._id, roomNo: r.roomNo }; }

async function getMyUser(openid) {
  var res = await db.collection('users').where({ _openid: openid }).limit(1).get();
  return res.data[0] || null;
}

async function getRoom(roomId) {
  if (!roomId) return null;
  try {
    var res = await db.collection('rooms').doc(roomId).get();
    return res.data || null;
  } catch (e) { return null; }
}

async function getRoomByNo(roomNo) {
  var res = await db.collection('rooms').where({ roomNo: roomNo }).limit(1).get();
  return res.data[0] || null;
}

async function getMyActiveRoom(openid) {
  var res = await db.collection('rooms').where({ status: 'active', playerOpenids: openid }).limit(5).get();
  // 只统计「尚未个人结算」的房间：个人结算后即可加入下一个房间
  for (var i = 0; i < res.data.length; i++) {
    var r = res.data[i];
    if (!Array.isArray(r.players)) continue;
    var me = r.players.filter(function (p) { return p && p.openid === openid; })[0];
    var activeList = r.activeOpenids || r.playerOpenids || [];
    if (me && !me.settled && activeList.indexOf(openid) >= 0) return r;
  }
  return null;
}

async function getTransfers(roomId) {
  var res = await db.collection('transfers').where({ roomId: roomId }).limit(1000).get();
  // 只返回展示/计算必需字段：历史数据里可能残留 base64 avatar 大字段，绝不能带出
  return res.data.map(function (t) {
    var f = t.from || {};
    var to = t.to || {};
    return {
      _id: t._id,
      roomId: t.roomId,
      roomNo: t.roomNo,
      from: { uid: f.uid, name: f.name, emoji: f.emoji, openid: f.openid },
      to: { uid: to.uid, name: to.name, emoji: to.emoji, openid: to.openid },
      amount: t.amount,
      ts: t.ts,
      undone: t.undone
    };
  });
}

async function createMyUser(openid) {
  for (var i = 0; i < 5; i++) {
    var uid = String(Math.floor(10000 + Math.random() * 90000));
    var dup = await db.collection('users').where({ uid: uid }).count();
    if (dup.total > 0) continue;
    var user = {
      _id: uid,
      _openid: openid,
      uid: uid,
      name: '玩家' + uid.slice(-3),
      emoji: lib.EMOJIS[Math.floor(Math.random() * lib.EMOJIS.length)],
      avatar: '',
      games: 0, wins: 0, losses: 0, draws: 0, points: 0,
      historyClearedAt: null,
      createdAt: new Date()
    };
    await db.collection('users').add({ data: user });
    return user;
  }
  throw new Error('UID_GEN_FAIL');
}

function meAsPlayer(user, openid) {
  // 房间成员快照不存头像大字段：客户端显示时从 users 表实时合并（profileMap）
  return { uid: user.uid, openid: openid, name: user.name, emoji: user.emoji, avatar: '' };
}

/* ---------- 各业务动作 ---------- */

async function login(openid) {
  var user = await getMyUser(openid);
  if (!user) user = await createMyUser(openid);
  var currentRoom = await getMyActiveRoom(openid);
  return ok({ user: user, openid: openid, currentRoom: currentRoom ? roomBrief(currentRoom) : null });
}

async function updateProfile(openid, event) {
  var user = await getMyUser(openid);
  if (!user) return fail('NO_USER', '请重新进入小程序');
  var name = lib.validateName(event.name);
  if (!name) return fail('BAD_NAME', '昵称需 1-8 个字');
  var emoji = user.emoji;
  if (event.emoji && lib.EMOJIS.indexOf(event.emoji) >= 0) emoji = event.emoji;
  var avatar = user.avatar;
  if (event.avatar === '') avatar = '';
  else if (typeof event.avatar === 'string' && event.avatar.indexOf('cloud://') === 0) avatar = event.avatar;
  else if (typeof event.avatar === 'string' && event.avatar.indexOf('data:image/') === 0) {
    if (event.avatar.length > 700 * 1024) return fail('AVATAR_TOO_LARGE', '头像文件过大');
    avatar = event.avatar;
  }
  await db.collection('users').doc(user._id).update({ data: { name: name, emoji: emoji, avatar: avatar } });
  // 同步到当前所在房间：房间页 watch 实时推送，所有成员立即看到新名字/新头像
  var activeRoom = await getMyActiveRoom(openid);
  if (activeRoom) {
    var players = (activeRoom.players || []).map(function (p) {
      if (p.openid !== openid) return p;
      return { uid: p.uid, openid: openid, name: name, emoji: emoji, avatar: '' };
    });
    await db.collection('rooms').doc(activeRoom._id).update({ data: { players: players } });
  }
  return ok({ user: Object.assign({}, user, { name: name, emoji: emoji, avatar: avatar }) });
}

async function createRoom(openid) {
  var user = await getMyUser(openid);
  if (!user) return fail('NO_USER', '请重新进入小程序');
  var existing = await getMyActiveRoom(openid);
  if (existing) return fail('IN_ROOM', '你已在房间 ' + existing.roomNo + ' 中，需先个人结算或等自动结算', { currentRoom: roomBrief(existing) });
  var roomNo = '';
  for (var i = 0; i < 5; i++) {
    var no = lib.genRoomNo();
    var dup = await db.collection('rooms').where({ roomNo: no, status: 'active' }).count();
    if (dup.total === 0) { roomNo = no; break; }
  }
  if (!roomNo) return fail('ROOM_NO_FAIL', '房号生成失败，请重试');
  var room = {
    roomNo: roomNo,
    status: 'active',
    players: [meAsPlayer(user, openid)],
    playerOpenids: [openid],
    activeOpenids: [openid],
    ownerOpenid: openid,
    ownerUid: user.uid,
    createdAt: new Date(),
    settledAt: null,
    results: null
  };
  var res = await db.collection('rooms').add({ data: room });
  room._id = res._id;
  return ok({ room: room });
}

async function joinRoom(openid, event) {
  var user = await getMyUser(openid);
  if (!user) return fail('NO_USER', '请重新进入小程序');
  var roomNo = String(event.roomNo || '').trim().toUpperCase();
  if (!/^\d{4}-\d{4}$/.test(roomNo)) return fail('BAD_ROOM_NO', '房号格式如 1025-6834');
  var room = await getRoomByNo(roomNo);
  if (!room) return fail('ROOM_NOT_FOUND', '房间不存在，请核对房号');
  var existing = await getMyActiveRoom(openid);
  if (existing && existing._id !== room._id) {
    return fail('IN_ROOM', '你已在房间 ' + existing.roomNo + ' 中，需先个人结算或等自动结算', { currentRoom: roomBrief(existing) });
  }
  if (room.status !== 'active') return fail('ROOM_SETTLED', '该房间已结算');
  if (room.players.some(function (p) { return p.openid === openid; })) {
    return ok({ room: room, transfers: await getTransfers(room._id) });
  }
  if (room.players.length >= lib.MAX_PLAYERS) return fail('ROOM_FULL', '房间已满（最多 ' + lib.MAX_PLAYERS + ' 人）');
  var me = meAsPlayer(user, openid);
  var activeOpenids = room.activeOpenids || (room.playerOpenids || []).slice();
  if (activeOpenids.indexOf(openid) < 0) activeOpenids.push(openid);
  await db.collection('rooms').doc(room._id).update({
    data: { players: _.push([me]), playerOpenids: _.push([openid]), activeOpenids: activeOpenids }
  });
  room.players = room.players.concat([me]);
  return ok({ room: room, transfers: await getTransfers(room._id) });
}

// 观察者进入：只读获取房间与全部流水（不加入成员、不受单房间限制，服务端返回全量流水避免小程序端 20 条截断）
async function observeRoom(openid, event) {
  var user = await getMyUser(openid);
  if (!user) return fail('NO_USER', '请重新进入小程序');
  var room = null;
  if (event.roomId) room = await getRoom(event.roomId);
  else if (event.roomNo) {
    var roomNo = String(event.roomNo || '').trim().toUpperCase();
    if (!/^\d{4}-\d{4}$/.test(roomNo)) return fail('BAD_ROOM_NO', '房号格式如 1025-6834');
    room = await getRoomByNo(roomNo);
  }
  if (!room) return fail('ROOM_NOT_FOUND', '房间不存在');
  var isMember = room.players.some(function (p) { return p.openid === openid; });
  if (room.status === 'settled' && !isMember) return fail('NOT_MEMBER', '该战局与你无关');
  return ok({ room: room, transfers: await getTransfers(room._id) });
}

// 进入房间：roomId（当前房间/历史详情）或 roomNo（分享卡片/扫码）
async function enterRoom(openid, event) {
  var user = await getMyUser(openid);
  if (!user) return fail('NO_USER', '请重新进入小程序');
  var room = null;
  if (event.roomId) room = await getRoom(event.roomId);
  else if (event.roomNo) {
    var roomNo = String(event.roomNo || '').trim().toUpperCase();
    if (!/^\d{4}-\d{4}$/.test(roomNo)) return fail('BAD_ROOM_NO', '房号格式如 1025-6834');
    room = await getRoomByNo(roomNo);
  }
  if (!room) return fail('ROOM_NOT_FOUND', '房间不存在');
  var isMember = room.players.some(function (p) { return p.openid === openid; });
  if (room.status === 'settled') {
    if (!isMember) return fail('NOT_MEMBER', '该战局与你无关');
    return ok({ room: room, transfers: await getTransfers(room._id) });
  }
  if (!isMember) {
    var existing = await getMyActiveRoom(openid);
    if (existing && existing._id !== room._id) {
      return fail('IN_ROOM', '你已在房间 ' + existing.roomNo + ' 中，需先个人结算或等自动结算', { currentRoom: roomBrief(existing) });
    }
    if (room.players.length >= lib.MAX_PLAYERS) return fail('ROOM_FULL', '房间已满（最多 ' + lib.MAX_PLAYERS + ' 人）');
    var me = meAsPlayer(user, openid);
    var activeOpenids = room.activeOpenids || (room.playerOpenids || []).slice();
    if (activeOpenids.indexOf(openid) < 0) activeOpenids.push(openid);
    await db.collection('rooms').doc(room._id).update({
      data: { players: _.push([me]), playerOpenids: _.push([openid]), activeOpenids: activeOpenids }
    });
    room.players = room.players.concat([me]);
  } else {
    // 进入房间时刷新本人资料快照：改名/换头像后重新进房即生效（保留个人结算状态）
    var meOld = room.players.filter(function (p) { return p.openid === openid; })[0];
    var meNow = meAsPlayer(user, openid);
    meNow.settled = meOld.settled || false;
    meNow.settledNet = meOld.settledNet;
    meNow.settledAt = meOld.settledAt;
    var stale = (meOld.name !== meNow.name || meOld.emoji !== meNow.emoji || (meOld.avatar || '') !== (meNow.avatar || ''));
    if (stale) {
      var players = room.players.map(function (p) {
        return p.openid === openid ? meNow : p;
      });
      await db.collection('rooms').doc(room._id).update({ data: { players: players } });
      room.players = players;
    }
  }
  return ok({ room: room, transfers: await getTransfers(room._id) });
}

async function addTransfer(openid, event) {
  var user = await getMyUser(openid);
  if (!user) return fail('NO_USER', '请重新进入小程序');
  var room = await getRoom(event.roomId);
  if (!room || room.status !== 'active') return fail('ROOM_NOT_ACTIVE', '房间已结算，不能记账');
  var meP = null, toP = null;
  room.players.forEach(function (p) {
    if (p.openid === openid) meP = p;
    if (p.uid === event.toUid) toP = p;
  });
  if (!meP) return fail('NOT_MEMBER', '你不在本房间中');
  if (meP.settled) return fail('SELF_SETTLED', '你已个人结算，不能再记账');
  if (!toP || toP.openid === openid) return fail('BAD_TARGET', '转账对象无效');
  if (toP.settled) return fail('TARGET_SETTLED', toP.name + ' 已个人结算，不能再向其转账');
  var amount = lib.validateAmount(event.amount);
  if (!amount) return fail('BAD_AMOUNT', '请输入有效金额');
  // 防重复提交：2 秒内同人、同目标、同金额视为重复点击
  var dupe = await db.collection('transfers').where({
    roomId: room._id,
    'from.openid': openid,
    'to.openid': toP.openid,
    amount: amount,
    ts: _.gt(new Date(Date.now() - 2000))
  }).count();
  if (dupe.total > 0) return fail('DUPLICATE', '转账已提交，请勿重复点击');
  await db.collection('transfers').add({
    data: {
      roomId: room._id,
      roomNo: room.roomNo,
      from: { uid: meP.uid, name: meP.name, emoji: meP.emoji, openid: openid },
      to: { uid: toP.uid, name: toP.name, emoji: toP.emoji, openid: toP.openid },
      amount: amount,
      ts: new Date(),
      undone: false
    }
  });
  // 记录最近记账时间，供 1 小时无更新自动结算判定
  await db.collection('rooms').doc(room._id).update({ data: { lastTransferAt: new Date() } });
  return ok({});
}

// 房主判定：新房间记录 ownerOpenid；旧数据回退到第一个玩家（建房者始终排第一）
function roomOwnerOpenid(room) {
  return room.ownerOpenid || (room.players[0] && room.players[0].openid);
}

// 个人结算：锁定当前积分并退出游戏（保留在成员列表，不能被转账）；全员个人结算时立即整体归档
async function settleSelf(openid, event) {
  var user = await getMyUser(openid);
  if (!user) return fail('NO_USER', '请重新进入小程序');
  var room = await getRoom(event.roomId);
  if (!room || room.status !== 'active') return fail('ROOM_NOT_ACTIVE', '房间不在进行中');
  var me = room.players.filter(function (p) { return p.openid === openid; })[0];
  if (!me) return fail('NOT_MEMBER', '你不在本房间中');
  if (me.settled) return fail('ALREADY_SETTLED', '你已个人结算');
  var transfers = await getTransfers(room._id);
  var nets = lib.computeNets(room.players, transfers);
  var myNet = nets[user.uid] || 0;
  var settledAt = new Date();
  var players = room.players.map(function (p) {
    if (p.openid !== openid) return p;
    return Object.assign({}, p, { settled: true, settledNet: myNet, settledAt: settledAt });
  });
  var activeOpenids = room.activeOpenids || (room.playerOpenids || []).slice();
  activeOpenids = activeOpenids.filter(function (o) { return o !== openid; });
  await db.collection('rooms').doc(room._id).update({
    data: { players: players, activeOpenids: activeOpenids }
  });
  // 全员个人结算：立即整体结算归档（无流水则作废删除）
  var voided = false;
  if (activeOpenids.length === 0) {
    room.players = players;
    room.activeOpenids = activeOpenids;
    voided = (await doSettle(room)) === null;
  }
  return ok({ net: myNet, allSettled: activeOpenids.length === 0, voided: voided });
}

// 结算核心：汇总净积分、写结算快照、事务更新在场成员战绩
// 无任何有效流水的对局：作废——不计战绩、不进历史，直接删除房间记录
async function doSettle(room) {
  var transfers = await getTransfers(room._id);
  var activeTransfers = transfers.filter(function (t) { return !t.undone; });
  if (activeTransfers.length === 0) {
    await db.collection('transfers').where({ roomId: room._id }).remove();
    await db.collection('rooms').doc(room._id).remove();
    return null;
  }
  var nets = lib.computeNets(room.players, transfers);
  var results = lib.buildResults(room.players, nets);
  var settledAt = new Date();
  var transaction = await db.startTransaction();
  try {
    await transaction.collection('rooms').doc(room._id).update({
      data: { status: 'settled', settledAt: settledAt, results: results }
    });
    for (var i = 0; i < room.players.length; i++) {
      var p = room.players[i];
      var net = nets[p.uid] || 0;
      var inc = { games: _.inc(1), points: _.inc(net) };
      if (net > 0) inc.wins = _.inc(1);
      else if (net < 0) inc.losses = _.inc(1);
      else inc.draws = _.inc(1);
      await transaction.collection('users').doc(p.uid).update({ data: inc });
    }
    await transaction.commit();
  } catch (e) {
    await transaction.rollback();
    return null;
  }
  room.status = 'settled';
  room.settledAt = settledAt;
  room.results = results;
  return room;
}

// 定时触发器：转账 1 小时未更新的进行中房间自动结算（每 10 分钟扫描一次）
async function autoSettleScan() {
  var cutoff = Date.now() - 60 * 60 * 1000;
  var res = await db.collection('rooms').where({ status: 'active' }).limit(100).get();
  var settled = 0;
  var voided = 0;
  for (var i = 0; i < res.data.length; i++) {
    var room = res.data[i];
    var last = room.lastTransferAt ? new Date(room.lastTransferAt).getTime() : new Date(room.createdAt).getTime();
    if (last < cutoff) {
      if (await doSettle(room)) settled++;
      else voided++;
    }
  }
  return ok({ settled: settled, voided: voided, voidCleaned: (await cleanupVoidRooms()).removed });
}

// 清理作废对局：已结算但无任何有效流水的对局直接删除（并发安全，重复执行无害）；战绩由 rebuildStats 重算
async function cleanupVoidRooms() {
  var res = await db.collection('rooms').where({ status: 'settled' }).limit(100).get();
  var removed = 0;
  for (var i = 0; i < res.data.length; i++) {
    var room = res.data[i];
    var transfers = await getTransfers(room._id);
    var active = transfers.filter(function (t) { return !t.undone; });
    if (active.length > 0) continue;
    await db.collection('transfers').where({ roomId: room._id }).remove();
    await db.collection('rooms').doc(room._id).remove();
    removed++;
  }
  return ok({ removed: removed });
}

// 战绩重建：以数据库里真实存在的结算对局为唯一事实来源，重算所有用户的场次/胜负平/积分
// 用于修复被历史 bug 污染的统计数据（控制台云端测试执行：{"action":"rebuildStats"}）
async function rebuildStats() {
  var users = await db.collection('users').limit(1000).get();
  var cleared = {};
  users.data.forEach(function (u) {
    cleared[u._openid] = u.historyClearedAt ? new Date(u.historyClearedAt).getTime() : 0;
  });
  var res = await db.collection('rooms').where({ status: 'settled' }).limit(1000).get();
  var stats = {};
  (res.data || []).forEach(function (room) {
    var settledTime = new Date(room.settledAt).getTime();
    var hidden = room.hiddenFor || [];
    (room.results || []).forEach(function (p) {
      // 本人已删除的对局、本人清空历史之前结算的对局，不计入
      if (hidden.indexOf(p.openid) >= 0) return;
      if (settledTime <= (cleared[p.openid] || 0)) return;
      var st = stats[p.openid] || (stats[p.openid] = { games: 0, wins: 0, losses: 0, draws: 0, points: 0 });
      st.games++;
      st.points = Math.round((st.points + (p.net || 0)) * 100) / 100;
      if (p.net > 0) st.wins++;
      else if (p.net < 0) st.losses++;
      else st.draws++;
    });
  });
  var fixed = 0;
  for (var i = 0; i < users.data.length; i++) {
    var u = users.data[i];
    var st = stats[u._openid] || { games: 0, wins: 0, losses: 0, draws: 0, points: 0 };
    if (u.games !== st.games || u.wins !== st.wins || u.losses !== st.losses || u.draws !== st.draws || u.points !== st.points) {
      await db.collection('users').doc(u._id).update({ data: st });
      fixed++;
    }
  }
  return ok({ rooms: (res.data || []).length, usersFixed: fixed });
}

async function clearHistory(openid) {
  var user = await getMyUser(openid);
  if (!user) return fail('NO_USER', '请重新进入小程序');
  await db.collection('users').doc(user._id).update({
    data: { games: 0, wins: 0, losses: 0, draws: 0, points: 0, historyClearedAt: new Date() }
  });
  return ok({});
}

// 好友排行：与我结算过战局的所有玩家，按总积分排名；传 month（YYYY-MM）只看单月战绩
async function getLeaderboard(openid, event) {
  var user = await getMyUser(openid);
  if (!user) return fail('NO_USER', '请重新进入小程序');
  var month = (event && event.month) ? String(event.month) : '';
  if (month && !/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) return fail('BAD_MONTH', '月份格式错误');
  var roomsRes = await db.collection('rooms').where({ status: 'settled', playerOpenids: openid }).limit(100).get();
  var monthsMap = {};
  roomsRes.data.forEach(function (r) {
    var d = new Date(r.settledAt);
    monthsMap[d.getFullYear() + '-' + lib.pad(d.getMonth() + 1)] = true;
  });
  var months = Object.keys(monthsMap).sort().reverse();
  var list = [];
  if (month) {
    // 单月战绩：从该月结算对局的快照重算（本人已删除的对局不计入）
    var stats = {};
    roomsRes.data.forEach(function (r) {
      var hidden = r.hiddenFor || [];
      if (hidden.indexOf(openid) >= 0) return;
      var d = new Date(r.settledAt);
      if ((d.getFullYear() + '-' + lib.pad(d.getMonth() + 1)) !== month) return;
      (r.results || []).forEach(function (p) {
        var st = stats[p.openid] || (stats[p.openid] = { uid: p.uid, games: 0, wins: 0, losses: 0, draws: 0, points: 0 });
        st.games++;
        st.points = Math.round((st.points + (p.net || 0)) * 100) / 100;
        if (p.net > 0) st.wins++;
        else if (p.net < 0) st.losses++;
        else st.draws++;
      });
    });
    var ids = Object.keys(stats);
    var monthPlayers = [];
    for (var i = 0; i < ids.length; i += 20) {
      // stats 以 openid 为键，查询用户资料须用 _openid 匹配
      var res = await db.collection('users').where({ _openid: _.in(ids.slice(i, i + 20)) }).get();
      monthPlayers = monthPlayers.concat(res.data);
    }
    list = monthPlayers.map(function (p) {
      // 用户档案里的字段名是 _openid（带下划线），不是 openid
      var st = stats[p._openid] || { games: 0, wins: 0, losses: 0, draws: 0, points: 0 };
      var wins = st.wins || 0;
      return {
        uid: p.uid, name: p.name, emoji: p.emoji, avatar: p.avatar,
        games: st.games, wins: wins, losses: st.losses || 0, points: st.points,
        rate: st.games ? Math.round(wins / st.games * 100) + '%' : '0%',
        isMe: p.uid === user.uid
      };
    });
  } else {
    // 全部时间：用户档案累计统计
    var uidSet = {};
    uidSet[user.uid] = true;
    roomsRes.data.forEach(function (r) {
      (r.results || []).forEach(function (p) { uidSet[p.uid] = true; });
    });
    var uids = Object.keys(uidSet);
    var players = [];
    for (var j = 0; j < uids.length; j += 20) {
      var res2 = await db.collection('users').where({ uid: _.in(uids.slice(j, j + 20)) }).get();
      players = players.concat(res2.data);
    }
    list = players.map(function (p) {
      var wins = p.wins || 0;
      var losses = p.losses || 0;
      var games = (typeof p.games === 'number' && p.games >= 0) ? p.games : (wins + losses + (p.draws || 0));
      return {
        uid: p.uid, name: p.name, emoji: p.emoji, avatar: p.avatar,
        games: games, wins: wins, losses: losses, points: p.points,
        rate: games ? Math.round(wins / games * 100) + '%' : '0%',
        isMe: p.uid === user.uid
      };
    });
  }
  list.sort(function (a, b) { return b.points - a.points; });
  list.forEach(function (p, idx) { p.rank = idx + 1; });
  return ok({ list: list, months: months });
}

async function deleteHistory(openid, event) {
  var user = await getMyUser(openid);
  if (!user) return fail('NO_USER', '请重新进入小程序');
  var room = await getRoom(event.roomId);
  if (!room) return fail('NOT_FOUND', '该场对局不存在');
  if (!(room.playerOpenids || []).some(function (o) { return o === openid; })) {
    return fail('NOT_MEMBER', '只能删除自己参与的对局');
  }
  var hiddenFor = room.hiddenFor || [];
  if (hiddenFor.indexOf(openid) >= 0) return ok({});
  // 回退本人战绩（其他成员不动）
  var me = (room.results || []).filter(function (p) { return p.openid === openid; })[0];
  if (me) {
    var dec = { games: _.inc(-1), points: _.inc(-(me.net || 0)) };
    if (me.net > 0) dec.wins = _.inc(-1);
    else if (me.net < 0) dec.losses = _.inc(-1);
    else dec.draws = _.inc(-1);
    try {
      await db.collection('users').doc(user._id).update({ data: dec });
    } catch (e) {
      // 资料缺失时跳过，不阻塞删除
    }
  }
  hiddenFor.push(openid);
  await db.collection('rooms').doc(room._id).update({ data: { hiddenFor: hiddenFor } });
  return ok({});
}

// 清理快照中的 base64 头像大字段（历史 bug：转账/房间成员快照带了 base64 头像，大量流水时返回体超限）
// 控制台云端测试执行：{"action":"stripAvatars"} 会在时间预算内尽量多处理（约 14 秒 / 最多 1000 条）；
// 返回 hasMore:true 时用 {"action":"stripAvatars","skip":<nextSkip>} 续跑，直到 hasMore:false
// 逐条容错，不依赖批量 update / 点路径 / command.remove
async function stripAvatars(event) {
  event = event || {};
  var out = { scanned: 0, transfersFixed: 0, roomsScanned: 0, roomsCleaned: 0, hasMore: false, nextSkip: 0, errors: [] };
  var pageSize = 20;
  var pages = Math.max(1, Math.min(100, parseInt(event.pages, 10) || 50));
  var skip = Math.max(0, parseInt(event.skip, 10) || 0);
  var startedAt = Date.now();
  var TIME_BUDGET = 14000; // 云函数超时 20 秒，留余量；到点提前返回 nextSkip 供续跑
  // 1. transfers：把 from/to 整体重写为精简字段（去掉 avatar）
  try {
    var full = false;
    for (var p = 0; p < pages; p++) {
      if (Date.now() - startedAt > TIME_BUDGET) { full = true; break; }
      var tres = await db.collection('transfers').orderBy('_id', 'asc').skip(skip).limit(pageSize).get();
      var list = tres.data || [];
      out.scanned += list.length;
      if (!list.length) { full = false; break; }
      var tasks = [];
      list.forEach(function (t) {
        if (!t.from || !t.to) return;
        var need = ('avatar' in t.from) || ('avatar' in t.to);
        if (!need) return;
        var patch = {
          from: { uid: t.from.uid, name: t.from.name, emoji: t.from.emoji, openid: t.from.openid },
          to: { uid: t.to.uid, name: t.to.name, emoji: t.to.emoji, openid: t.to.openid }
        };
        tasks.push(
          db.collection('transfers').doc(t._id).update({ data: patch })
            .then(function () { out.transfersFixed++; })
            .catch(function (err) { out.errors.push('t:' + ((err && err.message) || err)); })
        );
      });
      if (tasks.length) await Promise.all(tasks);
      skip += list.length;
      out.nextSkip = skip;
      full = (list.length === pageSize);
      if (!full) break;
    }
    out.hasMore = full;
  } catch (e) {
    out.errors.push('transfers:' + ((e && e.message) || e));
  }
  // 2. rooms：players / results 数组里的 avatar 置空（保留其他字段），最多扫 100 个房间
  try {
    var rskip = 0;
    for (var rp = 0; rp < 5; rp++) {
      var roomsRes = await db.collection('rooms').orderBy('_id', 'asc').skip(rskip).limit(pageSize).get();
      var rlist = roomsRes.data || [];
      if (!rlist.length) break;
      out.roomsScanned += rlist.length;
      var rtasks = [];
      rlist.forEach(function (room) {
        var patch = {};
        var changed = false;
        if (Array.isArray(room.players) && room.players.some(function (pl) { return pl && pl.avatar; })) {
          patch.players = room.players.map(function (pl) {
            if (!pl) return pl;
            var c = Object.assign({}, pl);
            c.avatar = '';
            return c;
          });
          changed = true;
        }
        if (Array.isArray(room.results) && room.results.some(function (pl) { return pl && pl.avatar; })) {
          patch.results = room.results.map(function (pl) {
            if (!pl) return pl;
            var c = Object.assign({}, pl);
            c.avatar = '';
            return c;
          });
          changed = true;
        }
        if (changed) {
          rtasks.push(
            db.collection('rooms').doc(room._id).update({ data: patch })
              .then(function () { out.roomsCleaned++; })
              .catch(function (err) { out.errors.push('r:' + ((err && err.message) || err)); })
          );
        }
      });
      if (rtasks.length) await Promise.all(rtasks);
      if (rlist.length < pageSize) break;
      rskip += rlist.length;
    }
  } catch (e) {
    out.errors.push('rooms:' + ((e && e.message) || e));
  }
  return ok(out);
}

// 头像迁移：把存量 cloud:// 云存储头像并发下载并转成 base64 存入用户文档（脱离云存储读权限）
async function migrateAvatars() {
  var users = await db.collection('users').limit(1000).get();
  var targets = users.data.filter(function (u) {
    return u.avatar && u.avatar.indexOf('cloud://') === 0;
  });
  var migrated = 0;
  var skipped = 0;
  // 并发处理，缩短耗时（云函数默认超时只有 3 秒）
  await Promise.all(targets.map(async function (u) {
    try {
      var dl = await cloud.downloadFile({ fileID: u.avatar });
      var buf = dl.fileContent;
      if (!buf || !buf.length || buf.length > 400 * 1024) { skipped++; return; }
      var mime = 'image/jpeg';
      if (buf[0] === 0x89 && buf[1] === 0x50) mime = 'image/png';
      else if (buf[0] === 0x47 && buf[1] === 0x49) mime = 'image/gif';
      else if (buf[0] === 0x52 && buf[1] === 0x49) mime = 'image/webp';
      var dataUrl = 'data:' + mime + ';base64,' + buf.toString('base64');
      await db.collection('users').doc(u._id).update({ data: { avatar: dataUrl } });
      migrated++;
    } catch (e) {
      skipped++;
    }
  }));
  return ok({ migrated: migrated, skipped: skipped });
}

// 测试重置：清空全部对局与流水，所有用户战绩归零（保留昵称/头像/uid）
async function resetAllData() {
  var removed = { rooms: 0, transfers: 0 };
  for (var guard = 0; guard < 500; guard++) {
    var t = await db.collection('transfers').limit(100).get();
    if (!t.data.length) break;
    for (var i = 0; i < t.data.length; i++) {
      await db.collection('transfers').doc(t.data[i]._id).remove();
      removed.transfers++;
    }
  }
  for (var guard2 = 0; guard2 < 500; guard2++) {
    var r = await db.collection('rooms').limit(100).get();
    if (!r.data.length) break;
    for (var j = 0; j < r.data.length; j++) {
      await db.collection('rooms').doc(r.data[j]._id).remove();
      removed.rooms++;
    }
  }
  var u = await db.collection('users').limit(1000).get();
  for (var k = 0; k < u.data.length; k++) {
    await db.collection('users').doc(u.data[k]._id).update({
      data: { games: 0, wins: 0, losses: 0, draws: 0, points: 0, historyClearedAt: null }
    });
  }
  return ok({ removed: removed, usersReset: u.data.length });
}

// 房间小程序码（微信扫一扫进入；正式发布后所有人可用，体验阶段限体验成员）
async function getRoomQR(openid, event) {
  var room = await getRoom(event.roomId);
  if (!room) return fail('NOT_FOUND', '房间不存在');
  try {
    var res = await cloud.openapi.wxacode.getUnlimited({
      scene: room.roomNo,
      page: 'pages/room/room',
      checkPath: false,
      width: 430
    });
    return ok({ qrcode: res.buffer.toString('base64') });
  } catch (e) {
    return fail('QR_FAIL', '小程序码生成失败（正式发布后可用），可先使用房号或分享卡片');
  }
}

/* ---------- 入口 ---------- */

async function handle(event) {
  // 自检：验证部署版本与数据库连通性，控制台云端测试执行 {"action":"ping"}
  if (event.action === 'ping') {
    var info = { version: '2026-12-22-1', node: process.version, time: new Date().toISOString() };
    try {
      var pr = await db.collection('users').limit(1).get();
      info.db = 'ok';
      info.usersReadable = (pr.data || []).length;
    } catch (e) {
      info.db = 'fail';
      info.dbError = (e && e.message) || String(e);
    }
    return ok(info);
  }
  // 定时触发器：自动结算扫描（转账 1 小时未更新的进行中房间）
  if (event.Type === 'Timer') {
    try {
      return await autoSettleScan();
    } catch (e) {
      return fail('AUTO_SETTLE_ERROR', (e && e.message) || '自动结算扫描异常');
    }
  }
  // 客户端触发的自动结算扫描：首页/房间页打开时调用，无需用户身份
  if (event.action === 'autoSettle') {
    try {
      return await autoSettleScan();
    } catch (e) {
      return fail('AUTO_SETTLE_ERROR', (e && e.message) || '自动结算扫描异常');
    }
  }
  // 测试重置：清空全部对局/流水，所有用户战绩归零（仅测试阶段使用，上线前可删除）
  if (event.action === 'resetAllData') {
    return await resetAllData();
  }
  // 头像迁移：存量云存储头像转 base64 存库（控制台云端测试触发，无需用户身份）
  if (event.action === 'migrateAvatars') {
    return await migrateAvatars();
  }
  // 清理快照中的 base64 头像大字段（控制台云端测试触发，无需用户身份）
  if (event.action === 'stripAvatars') {
    try {
      return await stripAvatars(event);
    } catch (e) {
      return fail('STRIP_FAIL', (e && e.message) || '清理失败');
    }
  }
  // 维护清理：删除已结算但无流水的作废对局（控制台云端测试或自动扫描触发，无需用户身份）
  if (event.action === 'cleanupVoidRooms') {
    return await cleanupVoidRooms();
  }
  // 战绩重建：以真实结算对局重算所有用户统计（控制台云端测试触发，无需用户身份）
  if (event.action === 'rebuildStats') {
    return await rebuildStats();
  }
  var wxContext = cloud.getWXContext();
  var openid = wxContext.OPENID;
  if (!openid) return fail('NO_AUTH', '无法获取用户身份');
  switch (event.action) {
    case 'login': return await login(openid);
    case 'updateProfile': return await updateProfile(openid, event);
    case 'createRoom': return await createRoom(openid);
    case 'joinRoom': return await joinRoom(openid, event);
    case 'enterRoom': return await enterRoom(openid, event);
    case 'observeRoom': return await observeRoom(openid, event);
    case 'addTransfer': return await addTransfer(openid, event);
    case 'settleSelf': return await settleSelf(openid, event);
    case 'clearHistory': return await clearHistory(openid);
    case 'getLeaderboard': return await getLeaderboard(openid, event);
    case 'deleteHistory': return await deleteHistory(openid, event);
    case 'getRoomQR': return await getRoomQR(openid, event);
    default: return fail('BAD_ACTION', '未知操作');
  }
}

exports.main = async function (event) {
  try {
    return await handle(event || {});
  } catch (e) {
    // 最外层兜底：任何未捕获异常都转成 JSON 返回，避免云函数直接抛 Function code exception
    return fail('SERVER_ERROR', (e && e.message) || '服务异常');
  }
};
