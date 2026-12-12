// 测试用：在 Node 里加载共用的 kuromoji（浏览器版用 XMLHttpRequest 读词典，这里换成读本地文件）
const fs = require('fs'), path = require('path');
const ROOT = path.join(__dirname, '../../vendor/kuromoji/');
global.XMLHttpRequest = class { open(m, u) { this.u = u; } send() { try { const b = fs.readFileSync(this.u); this.status = 200; this.response = b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength); this.onload && this.onload(); } catch (e) { this.status = 404; this.onerror && this.onerror(e); } } };
const kuromoji = require(ROOT + 'kuromoji.js');
module.exports = () => new Promise((res, rej) => kuromoji.builder({ dicPath: ROOT + 'dict/' }).build((e, t) => (e ? rej(e) : res(t))));
