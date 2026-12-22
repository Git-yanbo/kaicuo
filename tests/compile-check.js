// 用官方 miniprogram-compiler 真实编译整个 miniprogram/ 目录的 WXML 与 WXSS
var path = require('path');
var compiler = require('miniprogram-compiler');

var root = path.resolve(__dirname, '..', 'miniprogram');

try {
  compiler.wxmlToJs(root, {
    wxmlList: [
      'pages/index/index.wxml',
      'pages/room/room.wxml',
      'pages/history/history.wxml'
    ],
    wxsList: []
  });
  console.log('OK   全部 WXML 编译通过');
} catch (e) {
  console.error('FAIL WXML ::', (e.stderr && e.stderr.toString()) || e.message);
  process.exit(1);
}

try {
  compiler.wxssToJs(root, {
    wxssList: [
      'app.wxss',
      'pages/index/index.wxss',
      'pages/room/room.wxss',
      'pages/history/history.wxss'
    ]
  });
  console.log('OK   全部 WXSS 编译通过');
} catch (e) {
  console.error('FAIL WXSS ::', (e.stderr && e.stderr.toString()) || e.message);
  process.exit(1);
}
