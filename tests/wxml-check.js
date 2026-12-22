// WXML 严格检查：无值属性、未闭合标签、标签不匹配
var fs = require('fs');

var files = [
  'miniprogram/pages/index/index.wxml',
  'miniprogram/pages/room/room.wxml',
  'miniprogram/pages/history/history.wxml'
];

var problems = [];

files.forEach(function (f) {
  var src = fs.readFileSync(f, 'utf8');
  var tagRe = /<(\/?)([a-zA-Z][\w-]*)((?:"[^"]*"|'[^']*'|[^"'>])*?)(\/?)>/g;
  var stack = [];
  var m;
  while ((m = tagRe.exec(src))) {
    var closing = m[1] === '/';
    var name = m[2];
    var attrs = m[3];
    var selfClosed = m[4] === '/';

    if (!closing) {
      // 成对属性 name="value" / name='value'；剩下的裸单词即无值属性
      var rest = attrs
        .replace(/([a-zA-Z_][\w:.-]*)\s*=\s*"[^"]*"/g, ' ')
        .replace(/([a-zA-Z_][\w:.-]*)\s*=\s*'[^']*'/g, ' ');
      var bare = rest.match(/[a-zA-Z_][\w:.-]+/g) || [];
      bare.forEach(function (b) {
        problems.push(f + ': 无值属性 «' + b + '» (标签 ' + name + ')');
      });
    }

    if (!closing && !selfClosed) {
      stack.push(name);
    } else if (closing) {
      var top = stack.pop();
      if (top === undefined) {
        problems.push(f + ': 多余的闭合标签 </' + name + '>');
      } else if (top !== name) {
        problems.push(f + ': 标签不匹配 <' + top + '> 被 </' + name + '> 闭合');
      }
    }
  }
  stack.forEach(function (s) {
    problems.push(f + ': 未闭合标签 <' + s + '>');
  });
});

console.log(problems.length ? problems.join('\n') : 'WXML ALL CLEAN');
process.exit(problems.length ? 1 : 0);
