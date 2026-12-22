var app = getApp();
var util = require('../../utils/util');

Page({
  data: {
    user: null,
    stats: { wins: 0, losses: 0, rank: '—', netText: '0' },
    rooms: [],          // 全部（未筛选）战局
    shownRooms: [],     // 当前筛选下的战局
    filter: '',         // '' | 'win' | 'lose'
    years: [],          // [{year, rooms}]
    loading: true,
    leaderboard: []
  },

  onShow: function () {
    this.refresh();
  },

  onLoad: function () {
    this.swipeOffsets = {}; // roomId → 左滑露出的偏移（0 或 -72）
  },

  onPullDownRefresh: function () {
    this.refresh().then(function () {
      wx.stopPullDownRefresh();
    }).catch(function () {
      wx.stopPullDownRefresh();
    });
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

  refresh: function () {
    var that = this;
    return this.callApi('login').then(function (login) {
      if (!login.ok) {
        that.setData({ loading: false });
        wx.showToast({ title: login.msg || '加载失败', icon: 'none' });
        return;
      }
      app.globalData.user = login.user;
      app.globalData.openid = login.openid;
      var u = login.user;
      var clearedAt = u.historyClearedAt ? new Date(u.historyClearedAt).getTime() : 0;

      var db = wx.cloud.database();
      // 小程序端单次查询最多返回 20 条，用 settledAt 游标分页取全量（最多 100 场）
      var fetchPage = function (cursor, acc) {
        var cond = { status: 'settled', playerOpenids: login.openid };
        if (cursor) cond.settledAt = db.command.lt(cursor);
        return db.collection('rooms').where(cond)
          .orderBy('settledAt', 'desc').limit(20).get()
          .then(function (page) {
            var data = page.data || [];
            var all = acc.concat(data);
            if (data.length < 20 || all.length >= 100) return all;
            return fetchPage(data[data.length - 1].settledAt, all);
          });
      };
      return fetchPage(null, []).then(function (list) {
        var rooms = (list || []).filter(function (r) {
          return new Date(r.settledAt).getTime() > clearedAt;
        }).filter(function (r) {
          // 排除本人已删除（隐藏）的对局，不影响其他成员
          return !(r.hiddenFor || []).some(function (o) { return o === login.openid; });
        });
        that.setData({
          user: u,
          rooms: rooms,
          stats: {
            wins: u.wins,
            losses: u.losses,
            netText: util.fmtNet(u.points),
            rank: '…'
          }
        });
        that.applyFilter();
        that.loadProfiles(rooms);
        that.loadRank();
        that.setData({ loading: false });
      });
    }).catch(function () {
      that.setData({ loading: false });
      wx.showToast({ title: '网络异常，请重试', icon: 'none' });
    });
  },

  // 拉取战局成员的最新昵称（分批查询，客户端单次上限 20 条），用于成员列表显示
  loadProfiles: function (rooms) {
    var that = this;
    if (!wx.cloud || !rooms.length) return;
    var db = wx.cloud.database();
    var uidSet = {};
    rooms.forEach(function (r) {
      (r.results || []).forEach(function (p) { uidSet[p.uid] = true; });
    });
    var uids = Object.keys(uidSet);
    if (!uids.length) return;
    var batches = [];
    for (var i = 0; i < uids.length; i += 20) batches.push(uids.slice(i, i + 20));
    Promise.all(batches.map(function (b) {
      return db.collection('users').where({ _id: db.command.in(b) }).get()
        .catch(function () { return { data: [] }; });
    })).then(function (results) {
      var pmap = {};
      results.forEach(function (r2) {
        (r2.data || []).forEach(function (u) { pmap[u.uid] = u; });
      });
      that.pmap = pmap;
      that.applyFilter();
    }).catch(function () {
      // 读取失败时继续使用结算快照
    });
  },

  loadRank: function () {
    var that = this;
    this.callApi('getLeaderboard').then(function (r) {
      if (!r.ok) return;
      var me = r.list.filter(function (p) { return p.isMe; })[0];
      that.setData({ 'stats.rank': me ? String(me.rank) : '—' });
    });
  },

  /* ---------- 筛选 ---------- */

  applyFilter: function () {
    var that = this;
    var openid = app.globalData.openid;
    var pmap = this.pmap || {};
    var rooms = this.data.rooms;
    var filter = this.data.filter;
    var shown = rooms.filter(function (r) {
      var me = (r.results || []).filter(function (p) { return p.openid === openid; })[0];
      var net = me ? me.net : 0;
      if (filter === 'win') return net > 0;
      if (filter === 'lose') return net < 0;
      return true;
    });

    var rows = shown.map(function (r) {
      var me = (r.results || []).filter(function (p) { return p.openid === openid; })[0];
      var net = me ? me.net : 0;
      return {
        roomId: r._id,
        net: net,
        dateText: util.dateCn(r.settledAt),
        timeText: util.timeHms(r.settledAt),
        netText: util.fmtNet(net),
        netCls: util.netCls(net),
        badge: net > 0 ? 'w' : net < 0 ? 'l' : 'd',
        badgeText: net > 0 ? '胜' : net < 0 ? '负' : '平',
        offsetX: that.swipeOffsets[r._id] || 0,
        touching: false,
        members: (r.results || []).map(function (p) {
          var prof = pmap[p.uid];
          return {
            isMe: p.openid === openid,
            name: prof ? prof.name : p.name,
            netText: util.fmtNet(p.net),
            netCls: util.netCls(p.net)
          };
        })
      };
    });

    // 按年分组
    var yearMap = {};
    rows.forEach(function (row, i) {
      var y = new Date(shown[i].settledAt).getFullYear();
      (yearMap[y] = yearMap[y] || []).push(row);
    });
    var years = Object.keys(yearMap).sort(function (a, b) { return b - a; }).map(function (y) {
      var ynet = 0;
      yearMap[y].forEach(function (row) { ynet += row.net; });
      ynet = Math.round(ynet * 100) / 100;
      return {
        year: y,
        rooms: yearMap[y],
        yearText: ynet < 0 ? '支出: ' + util.fmtAmt(-ynet) : ynet > 0 ? '收入: ' + util.fmtAmt(ynet) : '收支平衡',
        yearCls: util.netCls(ynet)
      };
    });

    this.setData({ shownRooms: rows, years: years });
  },

  setFilter: function (e) {
    var f = e.currentTarget.dataset.f;
    this.setData({ filter: this.data.filter === f ? '' : f });
    this.applyFilter();
  },

  clearFilter: function () {
    this.setData({ filter: '' });
    this.applyFilter();
  },

  /* ---------- 交互 ---------- */

  openDetail: function (e) {
    var roomId = e.currentTarget.dataset.room;
    // 该行处于左滑打开状态时，点击仅收起，不进入详情
    if ((this.swipeOffsets[roomId] || 0) !== 0) {
      this.swipeOffsets[roomId] = 0;
      this.setRowSwipe(e.currentTarget.dataset, 0);
      return;
    }
    wx.navigateTo({ url: '/pages/room/room?roomId=' + roomId });
  },

  /* ---------- 左滑删除 ---------- */

  setRowSwipe: function (ds, offsetX, touching) {
    var patch = {};
    patch['years[' + ds.yi + '].rooms[' + ds.ri + '].offsetX'] = offsetX;
    if (touching !== undefined) patch['years[' + ds.yi + '].rooms[' + ds.ri + '].touching'] = touching;
    this.setData(patch);
  },

  onRowTouchStart: function (e) {
    var ds = e.currentTarget.dataset;
    this._swipe = {
      roomId: ds.room,
      yi: ds.yi,
      ri: ds.ri,
      startX: e.touches[0].clientX,
      startY: e.touches[0].clientY,
      base: this.swipeOffsets[ds.room] || 0,
      axis: '',
      offset: undefined
    };
    this.setRowSwipe(ds, this._swipe.base, true);
  },

  onRowTouchMove: function (e) {
    var s = this._swipe;
    if (!s) return;
    var dx = e.touches[0].clientX - s.startX;
    var dy = e.touches[0].clientY - s.startY;
    if (!s.axis) {
      if (Math.abs(dx) > 8 || Math.abs(dy) > 8) s.axis = Math.abs(dx) > Math.abs(dy) ? 'x' : 'y';
    }
    if (s.axis !== 'x') return;
    var off = Math.max(-72, Math.min(0, s.base + dx));
    s.offset = off;
    this.setRowSwipe({ yi: s.yi, ri: s.ri }, off);
  },

  onRowTouchEnd: function () {
    var s = this._swipe;
    if (!s) return;
    var off = (s.offset !== undefined) ? s.offset : s.base;
    var final = off < -36 ? -72 : 0;
    this.swipeOffsets[s.roomId] = final;
    this.setRowSwipe({ yi: s.yi, ri: s.ri }, final, false);
    this._swipe = null;
  },

  deleteHistory: function (e) {
    var that = this;
    var roomId = e.currentTarget.dataset.room;
    wx.showModal({
      title: '删除这场对局？',
      content: '将只从你的历史中移除该场并回退你本人的本场战绩，不影响其他成员的数据',
      confirmText: '删除',
      confirmColor: '#c74a37',
      success: function (res) {
        if (!res.confirm) return;
        that.callApi('deleteHistory', { roomId: roomId }).then(function (r) {
          if (!r.ok) { wx.showToast({ title: r.msg, icon: 'none' }); return; }
          delete that.swipeOffsets[roomId];
          that.refresh();
          wx.showToast({ title: '已删除该场对局', icon: 'none' });
        }).catch(function () {
          wx.showToast({ title: '网络异常，请重试', icon: 'none' });
        });
      }
    });
  },

  openLeaderboard: function () {
    wx.navigateTo({ url: '/pages/rank/rank' });
  },

});
