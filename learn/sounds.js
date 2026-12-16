// 知万物的提示音（#109）。每个音是一个振荡器：[波形, 开始秒, 起频, 终频, 时长秒, 峰值音量, 包络]。
// 峰值音量是音效音量为默认值 30 时的值，实际 = 峰值 × 音量 / 30；音量 0 = 静音。
// 包络：
//   btn（按钮互动 click / tap / on / off，按钮互动规格第 5 节，和试玩页相同）：频率在时长内指数滑到终频；音量从峰值指数降到 0.001，降音时长 = 时长 + 0.04 秒；振荡器在时长 + 0.05 秒停。
//   fb（答对音「欢快三连跳」，答对反馈试玩页候选 A）：8 毫秒升到峰值，在时长内指数降到 0.001；频率在时长的 80% 内滑到终频；振荡器在时长 + 0.02 秒停。
//   old（翻页、部分得分，沿用原来的声音）：10 毫秒升到峰值，在时长内降到 0.0001；振荡器在时长 + 0.01 秒停。
// 答错、完成（设计走查 5）：改用单词go 已定的「答错」（纸感：两个三角波 + 一小段带通噪声）和「完成」（水晶：四个钟声），写在 FX 里。
// 响度（设计走查 5）：和单词go、书读一样，每种声音先乘手机外放响度系数 GAIN，再乘设置音量 / 30，最后经输出限幅（-6dB）到扬声器。
const old = (f, st, du, v) => ["sine", st, f, f, du, v, "old"];
export const SOUNDS = {
  click: [["triangle", 0, 880, 520, 0.05, 0.22, "btn"]],
  tap: [["sine", 0, 1200, 1000, 0.035, 0.12, "btn"]],
  on: [["sine", 0, 660, 990, 0.09, 0.16, "btn"]],
  off: [["sine", 0, 880, 560, 0.09, 0.14, "btn"]],
  correct: [["triangle", 0, 784, 784, 0.09, 0.2, "fb"], ["triangle", 0.08, 988, 988, 0.09, 0.2, "fb"], ["triangle", 0.16, 1175, 1175, 0.09, 0.2, "fb"], ["triangle", 0.24, 1568, 1568, 0.32, 0.22, "fb"]],
  navigate: [old(440, 0, 0.045, 0.045)],
  part: [old(660, 0.05, 0.11, 0.1), old(740, 0.18, 0.13, 0.1)],
};
// 单词go 定稿音（和书读 reader.js 的 error、done 相同）
function sOsc(c, out, type, f, at, dur, peak, att = 0.003) { const t = c.currentTime + 0.01 + at, v = c.createOscillator(), g = c.createGain(); v.type = type; v.frequency.setValueAtTime(f, t); g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(peak, t + att); g.gain.exponentialRampToValueAtTime(0.0001, t + dur); v.connect(g); g.connect(out); v.start(t); v.stop(t + dur + 0.02); }
function sNz(c, out, ft, f, q, at, dur, peak) { const t = c.currentTime + 0.01 + at, len = Math.ceil(c.sampleRate * (dur + 0.02)), b = c.createBuffer(1, len, c.sampleRate), d = b.getChannelData(0); for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
  const n = c.createBufferSource(); n.buffer = b; const fl = c.createBiquadFilter(); fl.type = ft; fl.Q.value = q; fl.frequency.setValueAtTime(f, t);
  const g = c.createGain(); g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(peak, t + 0.002); g.gain.exponentialRampToValueAtTime(0.0001, t + dur); n.connect(fl); fl.connect(g); g.connect(out); n.start(t); n.stop(t + dur + 0.02); }
const sBell = (c, o, f, at, dur, peak) => { sOsc(c, o, "sine", f, at, dur, peak, 0.002); sOsc(c, o, "sine", f * 2.76, at, dur * 0.45, peak * 0.4, 0.001); sOsc(c, o, "sine", f * 5.4, at, dur * 0.2, peak * 0.18, 0.001); };
export const FX = {
  wrong: (c, o) => { sOsc(c, o, "triangle", 622, 0, 0.18, 0.22, 0.004); sOsc(c, o, "triangle", 466, 0.14, 0.26, 0.22, 0.004); sNz(c, o, "bandpass", 900, 1.4, 0, 0.05, 0.2); },
  done: (c, o) => { [1568, 1976, 2349, 3136].forEach((f, i) => sBell(c, o, f, i * 0.1, i === 3 ? 1.2 : 0.5, 0.2)); },
};
// 手机外放响度系数：答对 1、答错 1.38、完成 0.84 同单词go；部分得分按同样的量法（400Hz 以上的均方根响度）对齐到答对
export const GAIN = { correct: 1, part: 1.95, wrong: 1.38, done: 0.84 };
let lim = null, limAC = null;
const limiter = ac => { if (limAC !== ac || !lim) { limAC = ac; lim = ac.createDynamicsCompressor(); lim.threshold.value = -6; lim.knee.value = 6; lim.ratio.value = 12; lim.attack.value = 0.002; lim.release.value = 0.12; lim.connect(ac.destination); } return lim; };
// 在 ac（AudioContext）上排好 kind 这个音；vol 为设置里的音效音量（0～100）
export function scheduleSound(ac, kind, vol) {
  if (!vol) return 0;
  const out = ac.createGain(); out.gain.value = (GAIN[kind] ?? 1) * vol / 30; out.connect(limiter(ac));
  if (FX[kind]) { FX[kind](ac, out); return 1; }
  const now = ac.currentTime;
  let n = 0;
  for (const [w, st, f1, f2, du, peak, env] of SOUNDS[kind] || []) {
    // 按钮互动音、答对音照试玩页晚 10 毫秒开始；原来的音照旧从当前时刻开始。音量在 out 上统一乘
    const o = ac.createOscillator(), g = ac.createGain(), t = now + st + (env === "old" ? 0 : 0.01), v = Math.max(0.0002, peak);
    o.type = w; o.frequency.setValueAtTime(f1, t);
    if (env === "btn") {
      if (f2 !== f1) o.frequency.exponentialRampToValueAtTime(f2, t + du);
      g.gain.setValueAtTime(v, t); g.gain.exponentialRampToValueAtTime(0.001, t + du + 0.04);
      o.start(t); o.stop(t + du + 0.05);
    } else if (env === "fb") {
      if (f2 !== f1) o.frequency.exponentialRampToValueAtTime(f2, t + du * 0.8);
      g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(v, t + 0.008); g.gain.exponentialRampToValueAtTime(0.001, t + du);
      o.start(t); o.stop(t + du + 0.02);
    } else {
      g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(v, t + 0.01); g.gain.exponentialRampToValueAtTime(0.0001, t + du);
      o.start(t); o.stop(t + du + 0.01);
    }
    o.connect(g); g.connect(out); n++;
  }
  return n;
}
