var app = getApp();
var util = require('../../utils/util');

Page({
  data: {
    loading: true,
    room: null,          // 房间文档
    players: [],         // 玩家行（含净积分）
    transfers: [],       // 转账流水行
    transferGroups: [],  // 按局分组的流水（最新局在前）
    standings: [],       // 已结算排名
    // 转账弹窗
    showTransfer: false,
    transferTo: null,
    amounts: util.AMOUNTS,
    chosenAmt: null,     // null | 数字 | 'other'
    customAmt: '',
    // 房码弹窗
    showQR: false,
    qrBase64: '',
    qrLoading: false,
    qrFailed: false,
    // 观察者模式
    observer: false
  },

  onLoad: function (options) {
    var scene = options.scene ? decodeURIComponent(options.scene) : '';
    this.roomId = options.roomId || '';
    this.roomNoParam = options.roomNo || scene;
    this.observeMode = options.mode === 'observe';
    this.roomWatcher = null;
    this.transferWatcher = null;
    this.profileMap = {};
    this.avatarUrls = {};  // cloud:// fileID → 临时 https 地址缓存
    this._avAttempted = {}; // 已尝试解析的 fileID（失败不重试，防死循环）
    this.enter();
  },

  onUnload: function () {
    this.closeWatchers();
  },

  onHide: function () {
    this.closeWatchers();
  },

  onPullDownRefresh: function () {
    var that = this;
    this.enter().then(function () {
      wx.stopPullDownRefresh();
    }).catch(function () {
      wx.stopPullDownRefresh();
    });
  },

  onShow: function () {
    // 从后台切回或从其他页面返回时恢复监听
    if (this.roomId && !this.roomWatcher && this.data.room) {
      this.startWatch();
    }
    // 顺手做一次自动结算扫描（1 小时无记账的房间自动归档）
    if (this.data.room && this.data.room.status === 'active') {
      this.callApi('autoSettle').catch(function () { /* 静默失败 */ });
    }
  },

  callApi: function (action, data) {
    if (!wx.cloud) {
      return Promise.resolve({ ok: false, code: 'NO_CLOUD', msg: '云开发未配置：请按 SETUP.md 完成环境配置并部署云函数' });
    }
    return wx.cloud.callFunction({
      name: 'api2',
      data: Object.assign({ action: action }, data || {})
    }).then(function (res) { return res.result; });
  },

  /* ---------- 进入房间 ---------- */

  enter: function () {
    var that = this;
    if (this.observeMode) {
      return this.enterAsObserver();
    }
    return this.callApi('enterRoom', { roomId: this.roomId, roomNo: this.roomNoParam }).then(function (r) {
      if (!r.ok) {
        that.setData({ loading: false });
        that.handleEnterError(r);
        return;
      }
      that.roomId = r.room._id;
      that.setData({ loading: false, room: r.room });
      that.applyData(r.room, r.transfers);
      that.refreshProfiles(r.room.players);
      wx.setNavigationBarTitle({ title: '房间 ' + r.room.roomNo });
      that._watchRetry = 0;
      that.startWatch();
    }).catch(function () {
      that.setData({ loading: false });
      wx.showToast({ title: '网络异常，请重试', icon: 'none' });
    });
  },

  // 观察者进入：走云函数只读接口，不进成员列表、不受单房间限制；服务端返回全量流水（规避小程序端单次 20 条截断）
  enterAsObserver: function () {
    var that = this;
    if (!wx.cloud) {
      that.setData({ loading: false });
      wx.showToast({ title: '云开发未配置', icon: 'none' });
      return Promise.resolve();
    }
    return this.callApi('observeRoom', { roomId: this.roomId, roomNo: this.roomNoParam }).then(function (r) {
      if (!r.ok) {
        that.setData({ loading: false });
        that.handleEnterError(r);
        return;
      }
      that.roomId = r.room._id;
      that.setData({ loading: false, room: r.room, observer: true });
      that.applyData(r.room, r.transfers);
      that.refreshProfiles(r.room.players);
      wx.setNavigationBarTitle({ title: '围观 ' + r.room.roomNo });
      that.startWatch();
    }).catch(function () {
      that.setData({ loading: false });
      wx.showToast({ title: '网络异常，请重试', icon: 'none' });
    });
  },

  handleEnterError: function (r) {
    var that = this;
    if (r.code === 'IN_ROOM' && r.currentRoom) {
      wx.showModal({
        title: '已在房间中',
        content: r.msg,
        confirmText: '回到房间',
        success: function (res) {
          if (res.confirm) {
            wx.redirectTo({ url: '/pages/room/room?roomId=' + r.currentRoom.roomId });
          } else {
            wx.navigateBack({ fail: function () { wx.switchTab && wx.reLaunch({ url: '/pages/index/index' }); } });
          }
        }
      });
      return;
    }
    wx.showModal({
      title: '无法进入房间',
      content: r.msg || '请稍后重试',
      showCancel: false,
      success: function () {
        wx.navigateBack({ fail: function () { wx.reLaunch({ url: '/pages/index/index' }); } });
      }
    });
  },

  /* ---------- 实时监听 ---------- */

  startWatch: function () {
    var that = this;
    if (!wx.cloud || this.roomWatcher || !this.roomId) return;
    var db = wx.cloud.database();
    this.roomWatcher = db.collection('rooms').doc(this.roomId).watch({
      onChange: function (snapshot) {
        var doc = snapshot.docs ? snapshot.docs[0] : snapshot.doc;
        if (!doc) {
          // 房间记录被删除（无流水的对局作废）：提示并返回首页
          var removed = snapshot.type === 'delete' || (snapshot.docChanges || []).some(function (c) { return c.dataType === 'remove'; });
          if (removed) {
            that.closeWatchers();
            wx.showToast({ title: '本局无流水，已作废', icon: 'none' });
            setTimeout(function () { wx.navigateBack({ fail: function () { wx.reLaunch({ url: '/pages/index/index' }); } }); }, 900);
          }
          return;
        }
        that.applyData(doc, that.data.rawTransfers);
        that.refreshProfiles(doc.players);
      },
      onError: function (err) {
        console.error('房间监听异常', err);
        that.retryWatch();
      }
    });
    this.transferWatcher = db.collection('transfers').where({ roomId: this.roomId }).watch({
      onChange: function (snapshot) {
        // 增量合并而不是整体替换：初始/增量快照都可能只包含部分文档，
        // 直接替换会导致流水与积分回退。流水集合只增不改，按 _id 合并即可。
        var map = {};
        (that.data.rawTransfers || []).forEach(function (t) { map[t._id] = t; });
        (snapshot.docChanges || []).forEach(function (ch) {
          var rid = ch.docId || (ch.doc && ch.doc._id);
          if (ch.dataType === 'remove') {
            if (rid) delete map[rid];
          } else if (ch.doc && ch.doc._id) {
            map[ch.doc._id] = ch.doc;
          }
        });
        var merged = Object.keys(map).map(function (k) { return map[k]; });
        that.applyData(that.data.room, merged);
      },
      onError: function (err) {
        console.error('流水监听异常', err);
        that.retryWatch();
      }
    });
  },

  closeWatchers: function () {
    if (this.roomWatcher) { this.roomWatcher.close(); this.roomWatcher = null; }
    if (this.transferWatcher) { this.transferWatcher.close(); this.transferWatcher = null; }
  },

  // 实时监听连接失败（模拟器常见）：自动重连，最多 3 次
  retryWatch: function () {
    var that = this;
    this._watchRetry = (this._watchRetry || 0) + 1;
    if (this._watchRetry > 3) {
      wx.showToast({ title: '实时刷新连接失败，可下拉刷新同步', icon: 'none' });
      return;
    }
    this.closeWatchers();
    setTimeout(function () {
      if (that.roomId && that.data.room && that.data.room.status === 'active') {
        that.startWatch();
      }
    }, 3000);
  },

  // 云存储头像加载失败：回退到表情头像
  onAvatarErr: function (e) {
    var uid = e.currentTarget.dataset.uid;
    var patch = {};
    this.data.players.forEach(function (p, i) {
      if (p.uid === uid) patch['players[' + i + '].avatar'] = '';
    });
    this.setData(patch);
  },

  onStandAvatarErr: function (e) {
    var rank = e.currentTarget.dataset.rank;
    var patch = {};
    this.data.standings.forEach(function (p, i) {
      if (p.rank === rank) patch['standings[' + i + '].avatar'] = '';
    });
    this.setData(patch);
  },

  // 拉取成员最新资料（昵称/头像）覆盖进房快照：显示始终是当前资料，不依赖快照更新
  refreshProfiles: function (players) {
    var that = this;
    if (!wx.cloud || !players || !players.length) return;
    var db = wx.cloud.database();
    var uids = players.map(function (p) { return p.uid; });
    db.collection('users').where({ _id: db.command.in(uids) }).get().then(function (res) {
      var map = {};
      (res.data || []).forEach(function (u) { map[u.uid] = u; });
      that.profileMap = map;
      if (that.data.room) that.applyData(that.data.room, that.data.rawTransfers);
    }).catch(function () {
      // 读取失败时继续使用进房快照
    });
  },

  /* ---------- 数据渲染 ---------- */

  applyData: function (room, rawTransfers) {
    if (!room) return;
    // 防御：增量快照可能缺少 players 字段，沿用页面现有成员，避免成员列表被清空
    if ((!room.players || !room.players.length) && this.data.room && this.data.room.players && this.data.room.players.length) {
      room.players = this.data.room.players;
    }
    if (!room.players) room.players = [];
    console.log('[kc] applyData room=' + (room.roomNo || '?') + ' players=' + room.players.length + ' transfers=' + (rawTransfers || []).length);
    var openid = app.globalData.openid;
    var transfers = (rawTransfers || []).slice().sort(function (a, b) {
      return new Date(a.ts) - new Date(b.ts);
    });
    var nets = util.computeNets(room.players, transfers);

    var pmap = this.profileMap || {};
    var avCache = this.avatarUrls || {};
    var players = room.players.map(function (p) {
      var prof = pmap[p.uid];
      var n = nets[p.uid] || 0;
      var avRaw = prof ? (prof.avatar || '') : (p.avatar || '');
      // cloud:// 先换取临时 https 地址再渲染，加载更稳定
      var avatar = (avRaw.indexOf('cloud://') === 0 && avCache[avRaw]) ? avCache[avRaw] : avRaw;
      return {
        uid: p.uid,
        // 最新资料合并：资料字段为空时回退到进房快照，避免空值覆盖显示
        name: (prof && prof.name) ? prof.name : p.name,
        emoji: (prof && prof.emoji) ? prof.emoji : p.emoji,
        avatar: avatar,
        isMe: p.openid === openid,
        settled: !!p.settled,
        net: n,
        netText: util.fmtNet(n),
        netCls: util.netCls(n)
      };
    });
    var settledSelf = players.some(function (p) { return p.isMe && p.settled; });

    // 已撤销的流水（历史遗留数据）不展示、不计分；名字用最新资料
    var rows = transfers.filter(function (t) { return !t.undone; }).map(function (t) {
      var fromProf = pmap[t.from.uid];
      var toProf = pmap[t.to.uid];
      var amtText, amtCls;
      if (t.to.openid === openid) { amtText = '+' + util.fmtAmt(t.amount); amtCls = 'pos'; }
      else if (t.from.openid === openid) { amtText = '-' + util.fmtAmt(t.amount); amtCls = 'neg'; }
      else { amtText = util.fmtAmt(t.amount); amtCls = ''; }
      return {
        id: t._id,
        fromName: (fromProf && fromProf.name) ? fromProf.name : t.from.name,
        fromIsMe: t.from.openid === openid,
        toName: (toProf && toProf.name) ? toProf.name : t.to.name,
        toIsMe: t.to.openid === openid,
        amtText: amtText,
        amtCls: amtCls,
        meta: util.timeShort(t.ts),
        ts: new Date(t.ts).getTime()
      };
    });

    // 按间隔分局：相邻两笔超过 90 秒算下一局；展示时最新一局在最上、局内最新一笔在最上
    var ROUND_GAP = 90 * 1000;
    var groups = [];
    rows.forEach(function (row) {
      var last = groups[groups.length - 1];
      if (!last || row.ts - last.lastTs > ROUND_GAP) {
        groups.push({ round: groups.length + 1, lastTs: row.ts, rows: [row] });
      } else {
        last.lastTs = row.ts;
        last.rows.push(row);
      }
    });
    var transferGroups = groups.slice().reverse().map(function (g) {
      return { round: g.round, rows: g.rows.slice().reverse() };
    });

    var standings = [];
    if (room.status === 'settled' && room.results) {
      standings = room.results.map(function (p) {
        var prof = pmap[p.uid];
        var avRaw = prof ? (prof.avatar || '') : (p.avatar || '');
        var avatar = (avRaw.indexOf('cloud://') === 0 && avCache[avRaw]) ? avCache[avRaw] : avRaw;
        return {
          name: prof ? prof.name : p.name,
          emoji: prof ? prof.emoji : p.emoji,
          avatar: avatar,
          isMe: p.openid === openid,
          net: p.net, netText: util.fmtNet(p.net), netCls: util.netCls(p.net)
        };
      }).sort(function (a, b) { return b.net - a.net; })
        .map(function (p, i) {
          p.rank = i + 1;
          p.first = i === 0;
          return p;
        });
    }

    this.setData({
      room: room,
      rawTransfers: transfers,
      players: players,
      transfers: rows,
      transferGroups: transferGroups,
      standings: standings,
      settledSelf: settledSelf,
      settledTime: room.settledAt ? util.timeLong(room.settledAt) : ''
    });
    this.resolveAvatars();
  },

  // 云存储头像：把 cloud:// 换取成临时 https 地址（普通图片请求，不依赖云会话）
  resolveAvatars: function () {
    var that = this;
    if (!wx.cloud) return;
    var ids = [];
    var collect = function (rows) {
      (rows || []).forEach(function (p) {
        // 已尝试过解析的地址不再重试，避免 getTempFileURL 失败时形成死循环
        if (p.avatar && p.avatar.indexOf('cloud://') === 0 && !that.avatarUrls[p.avatar] && !that._avAttempted[p.avatar]) ids.push(p.avatar);
      });
    };
    collect(this.data.players);
    collect(this.data.standings);
    if (!ids.length) return;
    ids.forEach(function (id) { that._avAttempted[id] = true; });
    wx.cloud.getTempFileURL({ fileList: ids }).then(function (res) {
      (res.fileList || []).forEach(function (f) {
        if (f.tempFileURL) that.avatarUrls[f.fileID] = f.tempFileURL;
      });
      if (that.data.room) that.applyData(that.data.room, that.data.rawTransfers);
    }).catch(function () {
      // 解析失败时由 binderror 回退表情头像
    });
  },

  /* ---------- 转账 ---------- */

  openTransfer: function (e) {
    if (this.data.observer) {
      wx.showToast({ title: '观察者模式，不能记账', icon: 'none' });
      return;
    }
    if (!this.data.room || this.data.room.status !== 'active') return;
    // 每次打开弹窗重置提交状态，一次弹窗只允许提交一笔
    this.transferring = false;
    var uid = e.currentTarget.dataset.uid;
    var target = null;
    this.data.players.forEach(function (p) { if (p.uid === uid) target = p; });
    if (!target) return;
    if (target.isMe) return; // 自己的列不需要转账
    if (this.data.settledSelf) {
      wx.showToast({ title: '你已个人结算，不能再转账', icon: 'none' });
      return;
    }
    if (target.settled) {
      wx.showToast({ title: target.name + ' 已个人结算，不能转账', icon: 'none' });
      return;
    }
    this.setData({
      showTransfer: true,
      transferTo: target,
      chosenAmt: null,
      customAmt: ''
    });
  },

  pickAmt: function (e) {
    var v = e.currentTarget.dataset.amt;
    this.setData({ chosenAmt: v });
  },

  onCustomAmtInput: function (e) {
    this.setData({ customAmt: e.detail.value });
  },

  confirmTransfer: function () {
    var that = this;
    // 提交中禁止再次提交：防止连点造成重复转账
    if (this.transferring) return;
    var chosen = this.data.chosenAmt;
    if (chosen === null) {
      wx.showToast({ title: '请先选择金额', icon: 'none' });
      return;
    }
    var amount;
    if (chosen === 'other') {
      amount = parseFloat(this.data.customAmt);
      if (!(amount > 0) || amount > 100000) {
        wx.showToast({ title: '请输入有效金额', icon: 'none' });
        return;
      }
    } else {
      amount = Number(chosen);
    }
    this.transferring = true;
    wx.showLoading({ title: '提交中', mask: true });
    this.callApi('addTransfer', {
      roomId: this.roomId,
      toUid: this.data.transferTo.uid,
      amount: amount
    }).then(function (r) {
      wx.hideLoading();
      that.transferring = false;
      if (!r.ok) { wx.showToast({ title: r.msg, icon: 'none' }); return; }
      // 成功后关闭弹窗，再次转账需重新点击头像
      that.setData({ showTransfer: false, chosenAmt: null, customAmt: '' });
      wx.showToast({ title: '已记账：你向 ' + that.data.transferTo.name + ' 转账 ' + util.fmtAmt(amount), icon: 'none' });
    }).catch(function () {
      wx.hideLoading();
      that.transferring = false;
      wx.showToast({ title: '网络异常，请重试', icon: 'none' });
    });
  },

  /* ---------- 个人结算：锁定当前积分并离场 ---------- */

  openSettleSelf: function () {
    var that = this;
    var me = this.data.players.filter(function (p) { return p.isMe; })[0];
    var net = me ? me.net : 0;
    wx.showModal({
      title: '个人结算？',
      content: '本局你的积分将锁定为 ' + util.fmtNet(net) + '，不可撤销，也不能再参与本局转账。之后可创建或加入其他房间；全员个人结算或 1 小时无记账后，房间自动归档',
      confirmText: '个人结算',
      success: function (res) {
        if (!res.confirm) return;
        that.callApi('settleSelf', { roomId: that.roomId }).then(function (r) {
          if (!r.ok) { wx.showToast({ title: r.msg, icon: 'none' }); return; }
          if (r.allSettled) {
            wx.showToast({ title: r.voided ? '全员已结算，无流水对局已作废' : '全员已个人结算，房间已自动归档', icon: 'none' });
          } else {
            wx.showToast({ title: '已个人结算，本局积分 ' + util.fmtNet(r.net), icon: 'none' });
          }
        }).catch(function () {
          wx.showToast({ title: '网络异常，请重试', icon: 'none' });
        });
      }
    });
  },

  /* ---------- 房码 ---------- */

  openQR: function () {
    var that = this;
    this.setData({ showQR: true, qrBase64: '', qrFailed: false, qrLoading: true });
    this.callApi('getRoomQR', { roomId: this.roomId }).then(function (r) {
      if (r.ok) {
        that.setData({ qrBase64: 'data:image/png;base64,' + r.qrcode, qrLoading: false });
      } else {
        that.setData({ qrFailed: true, qrLoading: false });
      }
    }).catch(function () {
      that.setData({ qrFailed: true, qrLoading: false });
    });
  },

  closeQR: function () {
    this.setData({ showQR: false });
  },

  /* ---------- 分享 ---------- */

  onShareAppMessage: function () {
    var room = this.data.room || {};
    return {
      title: '来开搓！房间 ' + (room.roomNo || ''),
      path: '/pages/room/room?roomNo=' + (room.roomNo || '')
    };
  },

  /* ---------- 弹层 ---------- */

  closeModal: function () {
    this.setData({ showTransfer: false });
  },

  noop: function () { /* 阻止冒泡关闭 */ }
});
