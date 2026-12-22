// 静态交叉检查：WXML 类名 / 事件处理函数 是否有定义
var fs = require('fs');

var pages = ['index/index', 'room/room', 'history/history'];
var problems = [];

function escapeRe(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

pages.forEach(function (p) {
  var wxml = fs.readFileSync('miniprogram/pages/' + p + '.wxml', 'utf8');
  var js = fs.readFileSync('miniprogram/pages/' + p + '.js', 'utf8');
  var pageCss = fs.readFileSync('miniprogram/pages/' + p + '.wxss', 'utf8');
  var appCss = fs.readFileSync('miniprogram/app.wxss', 'utf8');
  var allCss = pageCss + ' ' + appCss;

  var classes = {};
  var m;
  var reClass = /class="([^"]+)"/g;
  while ((m = reClass.exec(wxml))) {
    // 只检查纯静态 class；含 {{ }} 的动态 class 由人工核对过
    if (m[1].indexOf('{{') >= 0) continue;
    m[1].split(/\s+/).forEach(function (c) {
      c = c.trim();
      if (c) classes[c] = true;
    });
  }
  Object.keys(classes).forEach(function (c) {
    if (!new RegExp('[.]' + escapeRe(c) + '[ ,{.:]').test(allCss)) {
      problems.push(p + ': 类未定义 .' + c);
    }
  });

  var reBind = /bind(?:tap|input|change)="([a-zA-Z0-9_]+)"/g;
  while ((m = reBind.exec(wxml))) {
    if (!new RegExp(m[1] + '\\s*[:=]').test(js)) {
      problems.push(p + ': 处理函数缺失 ' + m[1]);
    }
  }
  var reAva = /bindchooseavatar="([a-zA-Z0-9_]+)"/g;
  while ((m = reAva.exec(wxml))) {
    if (!new RegExp(m[1] + '\\s*[:=]').test(js)) {
      problems.push(p + ': 处理函数缺失 ' + m[1]);
    }
  }
});

console.log(problems.length ? problems.join('\n') : 'ALL CLEAN');
process.exit(problems.length ? 1 : 0);
