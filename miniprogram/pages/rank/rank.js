var app = getApp();

Page({
  data: {
    leaderboard: [],
    currentMonth: '', // 当月（YYYY-MM）
    month: '',        // '' = 全部
    loading: true
  },

  onLoad: function () {
    var d = new Date();
    var m = d.getMonth() + 1;
    this.setData({ currentMonth: d.getFullYear() + '-' + (m < 10 ? '0' : '') + m });
  },

  callApi: function (action, data) {
    if (!wx.cloud) {
      return Promise.resolve({ ok: false, code: 'NO_CLOUD', msg: '云开发未配置' });
    }
    return wx.cloud.callFunction({
      name: 'api2',
      data: Object.assign({ action: action }, data || {})
    }).then(function (res) { return res.result; });
  },

  onShow: function () {
    this.load();
  },

  onPullDownRefresh: function () {
    this.load().then(function () {
      wx.stopPullDownRefresh();
    }).catch(function () {
      wx.stopPullDownRefresh();
    });
  },

  pickMonth: function (e) {
    var m = e.currentTarget.dataset.m || '';
    if (m === this.data.month) return;
    this.setData({ month: m, loading: true });
    this.load();
  },

  load: function () {
    var that = this;
    return this.callApi('getLeaderboard', { month: this.data.month }).then(function (r) {
      if (!r.ok) {
        that.setData({ loading: false });
        wx.showToast({ title: r.msg || '加载失败', icon: 'none' });
        return;
      }
      that.setData({ leaderboard: r.list, loading: false });
      // 云存储头像换临时 https 地址
      if (wx.cloud) {
        var ids = [];
        r.list.forEach(function (p) { if (p.avatar && p.avatar.indexOf('cloud://') === 0) ids.push(p.avatar); });
        if (ids.length) {
          wx.cloud.getTempFileURL({ fileList: ids }).then(function (res2) {
            var map2 = {};
            (res2.fileList || []).forEach(function (f) { if (f.tempFileURL) map2[f.fileID] = f.tempFileURL; });
            var lb = that.data.leaderboard.map(function (p) {
              return (p.avatar && map2[p.avatar]) ? Object.assign({}, p, { avatar: map2[p.avatar] }) : p;
            });
            that.setData({ leaderboard: lb });
          }).catch(function () {});
        }
      }
    }).catch(function () {
      that.setData({ loading: false });
      wx.showToast({ title: '网络异常，请重试', icon: 'none' });
    });
  }
});
