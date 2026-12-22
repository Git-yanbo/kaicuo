// 开搓 · 打牌记账
App({
  onLaunch: function () {
    if (!wx.cloud) {
      console.error('基础库版本过低，请升级微信后使用');
      return;
    }
    // ★ 部署时替换为你自己的云开发环境 ID（见 SETUP.md 第 4 步）
    wx.cloud.init({
      env: 'cloud1-d9g82whop437067a8',
      traceUser: true
    });
  },
  globalData: {
    user: null,
    openid: ''
  }
});
