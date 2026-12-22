var app = getApp();
var util = require('../../utils/util');

Page({
  data: {
    user: null,
    stats: { games: 0, netText: '0', rate: '0%' },
    currentRoom: null,
    loading: true,
    debugErr: '',
    // 编辑信息
    showEdit: false,
    emojis: util.EMOJIS,
    editEmoji: '',
    editName: '',
    editAvatar: '',
    // 房间号加入
    showRoomNo: false,
    roomNoInput: '',
    // 规则说明
    showRules: false,
    // 正在进行的对局（围观入口）
    activeRooms: []
  },

  onShow: function () {
    this.refresh();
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
      return Promise.resolve({ ok: false, code: 'NO_CLOUD', msg: '云开发未配置：请按 SETUP.md 完成导入（真实 AppID）→ 开通云环境 → 填环境 ID → 部署云函数' });
    }
    return wx.cloud.callFunction({
      name: 'api2',
      data: Object.assign({ action: action }, data || {})
    }).then(function (res) { return res.result; });
  },

  refresh: function () {
    var that = this;
    // 先做一次自动结算扫描（转账 1 小时无更新的进行中房间自动归档），再加载用户与对局列表
    return this.callApi('autoSettle').catch(function () { return null; }).then(function () {
      return that.callApi('login');
    }).then(function (r) {
      if (!r || !r.ok) {
        console.error('[kc] login 失败', r);
        that.setData({ loading: false, debugErr: (r && (r.code + ' ' + (r.msg || ''))) || 'login 无返回' });
        wx.showToast({ title: (r && r.msg) || '加载失败', icon: 'none' });
        return;
      }
      app.globalData.user = r.user;
      app.globalData.openid = r.openid;
      var u = r.user;
      that.setData({
        user: u,
        debugErr: '',
        currentRoom: r.currentRoom,
        loading: false,
        stats: {
          games: u.games,
          netText: util.fmtNet(u.points),
          rate: u.games ? Math.round(u.wins / u.games * 100) + '%' : '0%'
        }
      });
      return that.loadActiveRooms(r.openid);
    }).catch(function (err) {
      console.error('[kc] refresh 失败', err);
      that.setData({ loading: false, debugErr: (err && (err.errMsg || err.message)) || '云函数调用异常' });
      wx.showToast({ title: '网络异常，请重试', icon: 'none' });
    });
  },

  // 云存储头像加载失败：回退到表情头像
  onHomeAvatarErr: function () {
    this.setData({ 'user.avatar': '' });
  },

  goHistory: function () {
    wx.navigateTo({ url: '/pages/history/history' });
  },

  /* ---------- 正在进行的对局（围观） ---------- */

  loadActiveRooms: function (openid) {
    var that = this;
    if (!wx.cloud) return Promise.resolve();
    var db = wx.cloud.database();
    var _ = db.command;
    // 小程序端单次查询最多 20 条：用 createdAt 游标分页取全量（最多 60 个活跃房间），避免旧房间被挤出列表
    var fetchPage = function (cursor, acc) {
      var cond = { status: 'active' };
      if (cursor) cond.createdAt = _.lt(cursor);
      return db.collection('rooms').where(cond)
        .orderBy('createdAt', 'desc').limit(20).get()
        .then(function (page) {
          var data = page.data || [];
          var all = acc.concat(data);
          if (data.length < 20 || all.length >= 60) return all;
          return fetchPage(data[data.length - 1].createdAt, all);
        });
    };
    return fetchPage(null, []).then(function (rooms) {
        // 收集所有玩家 uid，分批拉取最新昵称（客户端单次查询上限 20 条）
        var uidSet = {};
        rooms.forEach(function (r) {
          (r.players || []).forEach(function (p) { uidSet[p.uid] = true; });
        });
        var uids = Object.keys(uidSet);
        var batches = [];
        for (var i = 0; i < uids.length; i += 20) batches.push(uids.slice(i, i + 20));
        return Promise.all(batches.map(function (b) {
          return db.collection('users').where({ _id: _.in(b) }).get()
            .catch(function () { return { data: [] }; });
        })).then(function (results) {
          var pmap = {};
          results.forEach(function (r2) {
            (r2.data || []).forEach(function (u) { pmap[u.uid] = u; });
          });
          var rows = rooms.map(function (r) {
            var names = (r.players || []).map(function (p) {
              var prof = pmap[p.uid];
              return (prof && prof.name) ? prof.name : p.name;
            });
            var mine = (r.players || []).filter(function (p) { return p.openid === openid; })[0];
            return {
              roomId: r._id,
              roomNo: r.roomNo,
              count: names.length,
              namesText: names.join('、'),
              timeText: util.timeShort(r.createdAt),
              isMine: !!mine,
              mySettled: !!(mine && mine.settled)
            };
          });
          that.setData({ activeRooms: rows });
        });
      })
      .catch(function (err) {
        console.error('读取进行中对局失败', err);
      });
  },

  tapActiveRoom: function (e) {
    var row = this.data.activeRooms[Number(e.currentTarget.dataset.index)];
    if (!row) return;
    if (row.isMine) {
      wx.navigateTo({ url: '/pages/room/room?roomId=' + row.roomId });
      return;
    }
    wx.showModal({
      title: '围观 ' + row.roomNo + ' ？',
      content: '以观察者身份进入：实时查看积分和流水，不参与记账，随时退出',
      confirmText: '进入围观',
      success: function (res) {
        if (res.confirm) {
          wx.navigateTo({ url: '/pages/room/room?roomId=' + row.roomId + '&mode=observe' });
        }
      }
    });
  },

  /* ---------- 创建房间 ---------- */

  createRoom: function () {
    var that = this;
    if (this.data.currentRoom) {
      wx.showToast({ title: '你已在房间 ' + this.data.currentRoom.roomNo + ' 中，需先个人结算或等自动结算', icon: 'none' });
      return;
    }
    wx.showLoading({ title: '创建中' });
    this.callApi('createRoom').then(function (r) {
      wx.hideLoading();
      if (!r.ok) { wx.showToast({ title: r.msg, icon: 'none' }); return; }
      that.setData({ currentRoom: { roomId: r.room._id, roomNo: r.room.roomNo } });
      wx.navigateTo({ url: '/pages/room/room?roomId=' + r.room._id });
    }).catch(function () {
      wx.hideLoading();
      wx.showToast({ title: '网络异常，请重试', icon: 'none' });
    });
  },

  /* ---------- 输入房间号加入 ---------- */

  openRoomNo: function () {
    if (this.data.currentRoom) {
      wx.showToast({ title: '你已在房间 ' + this.data.currentRoom.roomNo + ' 中，需先个人结算或等自动结算', icon: 'none' });
      return;
    }
    this.setData({ showRoomNo: true, roomNoInput: '' });
  },

  onRoomNoInput: function (e) {
    this.setData({ roomNoInput: e.detail.value });
  },

  confirmRoomNo: function () {
    var no = (this.data.roomNoInput || '').trim().toUpperCase();
    if (!/^\d{4}-\d{4}$/.test(no)) {
      wx.showToast({ title: '房号格式如 1025-6834', icon: 'none' });
      return;
    }
    this.closeModal();
    wx.navigateTo({ url: '/pages/room/room?roomNo=' + no });
  },

  /* ---------- 编辑信息 ---------- */

  openEdit: function () {
    var u = this.data.user || {};
    this.setData({
      showEdit: true,
      editEmoji: u.emoji || util.EMOJIS[0],
      editName: u.name || '',
      editAvatar: u.avatar || ''
    });
  },

  pickEmoji: function (e) {
    this.setData({ editEmoji: e.currentTarget.dataset.emoji, editAvatar: '' });
  },

  onNameInput: function (e) {
    this.setData({ editName: e.detail.value });
  },

  // 使用微信头像（官方能力）：直接读成 base64 存数据库，不依赖云存储读权限
  onChooseAvatar: function (e) {
    var that = this;
    var tempPath = e.detail.avatarUrl;
    console.log('[kc] chooseAvatar', e.detail);
    if (!tempPath) {
      wx.showToast({ title: '未获取到头像，请重试', icon: 'none' });
      return;
    }
    wx.showLoading({ title: '处理头像' });
    wx.getFileSystemManager().readFile({
      filePath: tempPath,
      encoding: 'base64',
      success: function (res) {
        wx.hideLoading();
        var b64 = res.data || '';
        if (!b64) {
          wx.showToast({ title: '读取头像失败', icon: 'none' });
          return;
        }
        var mime = b64.indexOf('iVBOR') === 0 ? 'image/png' : 'image/jpeg';
        var dataUrl = 'data:' + mime + ';base64,' + b64;
        if (dataUrl.length > 500 * 1024) {
          wx.showToast({ title: '头像文件过大，请重新选择', icon: 'none' });
          return;
        }
        that.setData({ editAvatar: dataUrl });
      },
      fail: function () {
        wx.hideLoading();
        wx.showToast({ title: '读取头像失败', icon: 'none' });
      }
    });
  },

  useDefaultAvatar: function () {
    this.setData({ editAvatar: '' });
  },

  saveEdit: function () {
    var that = this;
    var name = (this.data.editName || '').trim().slice(0, 8);
    if (!name) {
      wx.showToast({ title: '请输入昵称', icon: 'none' });
      return;
    }
    this.callApi('updateProfile', {
      name: name,
      emoji: this.data.editAvatar ? '' : this.data.editEmoji,
      avatar: this.data.editAvatar
    }).then(function (r) {
      if (!r.ok) { wx.showToast({ title: r.msg, icon: 'none' }); return; }
      app.globalData.user = r.user;
      that.closeModal();
      that.refresh();
      wx.showToast({ title: '已保存', icon: 'success' });
    }).catch(function () {
      wx.showToast({ title: '网络异常，请重试', icon: 'none' });
    });
  },

  /* ---------- 弹层 ---------- */

  closeModal: function () {
    this.setData({ showEdit: false, showRoomNo: false, showRules: false });
  },

  openRules: function () {
    this.setData({ showRules: true });
  },

  noop: function () { /* 阻止冒泡关闭 */ }
});
