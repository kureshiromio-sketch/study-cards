// 知万物提示音参数（#109）：按钮互动四个音与按钮互动规格第 5 节一致，答对音为「欢快三连跳」，翻页、部分得分、答错、完成音不变；音量按设置缩放，0 静音
// 用法：node tests/regression/learn/sounds.test.mjs
import { SOUNDS, FX, GAIN, scheduleSound } from "../../../learn/sounds.js";
let pass = 0, fail = 0;
const ok = (c, m, x = "") => { if (c) { pass++; console.log("PASS ", m); } else { fail++; console.log("FAIL ", m, x); } };
const near = (a, b) => Math.abs(a - b) < 1e-9;
// 假 AudioContext：记录每个振荡器的波形、频率和音量曲线、起止时间
function fakeAC() {
  const log = [], outs = [], noise = [];
  const param = () => { const p = { calls: [] }; for (const m of ["setValueAtTime", "exponentialRampToValueAtTime", "linearRampToValueAtTime"]) p[m] = (v, t) => p.calls.push([m, v, t]); return p; };
  const node = () => ({ connect(x) { this.to = x; } });
  const ac = { log, outs, noise, currentTime: 100, destination: {}, sampleRate: 48000,
    createOscillator() { const o = { type: "sine", frequency: param(), connect(x) { o.to = x; }, start(t) { o.t0 = t; }, stop(t) { o.t1 = t; } }; log.push(o); ac.last = o; return o; },
    // 振荡器后面紧跟的那个增益是它的包络；其他的是每次放音的总音量（out）
    createGain() { const g = { ...node(), gain: { ...param(), value: 1 } }; if (ac.last && !ac.last.g) ac.last.g = g; else outs.push(g); return g; },
    createDynamicsCompressor() { const c = { ...node(), threshold: {}, knee: {}, ratio: {}, attack: {}, release: {} }; ac.comp = c; return c; },
    createBuffer(ch, len) { return { getChannelData: () => new Float32Array(len) }; },
    createBufferSource() { const n = { ...node(), start(t) { n.t0 = t; }, stop() {} }; noise.push(n); ac.last = null; return n; },
    createBiquadFilter() { return { ...node(), type: "", Q: {}, frequency: param() }; } };
  return ac;
}
// 规格第 5 节：振荡器一个；频率在时长内指数滑到终频；音量从峰值指数降到 0.001，降音时长 = 时长 + 0.04；时长 + 0.05 停
const BTN = { click: ["triangle", 880, 520, 0.05, 0.22], tap: ["sine", 1200, 1000, 0.035, 0.12], on: ["sine", 660, 990, 0.09, 0.16], off: ["sine", 880, 560, 0.09, 0.14] };
for (const [k, [w, f1, f2, du, v]] of Object.entries(BTN)) {
  const ac = fakeAC(); scheduleSound(ac, k, 30); const [o] = ac.log; const t = o?.t0;
  const fc = o?.frequency.calls || [], gc = o?.g.gain.calls || [];
  const good = ac.log.length === 1 && o.type === w && fc[0]?.[0] === "setValueAtTime" && fc[0][1] === f1 && fc[1]?.[0] === "exponentialRampToValueAtTime" && fc[1][1] === f2 && near(fc[1][2], t + du)
    && gc[0]?.[0] === "setValueAtTime" && near(gc[0][1], v) && gc[1]?.[0] === "exponentialRampToValueAtTime" && gc[1][1] === 0.001 && near(gc[1][2], t + du + 0.04) && near(o.t1, t + du + 0.05);
  ok(good, `${k}：${w} ${f1}→${f2} Hz，${du} 秒，峰值 ${v}（音量 30），降音 +0.04、停 +0.05`, JSON.stringify({ type: o?.type, fc, gc, t0: o?.t0, t1: o?.t1 }));
}
// 答对：欢快三连跳（三角波 784、988、1175 每个 0.09 秒，间隔 0.08；最后 1568 拖长 0.32 秒、峰值 0.22）
{
  const ac = fakeAC(); scheduleSound(ac, "correct", 30);
  const want = [[0, 784, 0.09, 0.2], [0.08, 988, 0.09, 0.2], [0.16, 1175, 0.09, 0.2], [0.24, 1568, 0.32, 0.22]];
  const base = ac.log[0]?.t0;
  const good = ac.log.length === 4 && ac.log.every((o, i) => { const [st, f, du, v] = want[i]; const gc = o.g.gain.calls; return o.type === "triangle" && o.frequency.calls[0][1] === f && o.frequency.calls.length === 1 && near(o.t0 - base, st) && near(gc[1][1], v) && near(gc[1][2], o.t0 + 0.008) && gc[2][1] === 0.001 && near(gc[2][2], o.t0 + du) && near(o.t1, o.t0 + du + 0.02); });
  ok(good, "答对：欢快三连跳 784 → 988 → 1175 → 1568 Hz（最后一个拖长 0.32 秒）");
}
// 翻页、部分得分不变（和 1.06 的定义逐项相同，音量在总音量上乘）
const OLD = { navigate: [[440, 0, 0.045, 0.045]], part: [[660, 0.05, 0.11, 0.1], [740, 0.18, 0.13, 0.1]] };
for (const [k, list] of Object.entries(OLD)) {
  const ac = fakeAC(); scheduleSound(ac, k, 30);
  const good = ac.log.length === list.length && ac.log.every((o, i) => { const [f, st, du, v] = list[i]; const gc = o.g.gain.calls; return o.type === "sine" && o.frequency.calls[0][1] === f && near(o.t0, 100 + st) && near(gc[1][1], v) && near(gc[1][2], 100 + st + 0.01) && gc[2][1] === 0.0001 && near(gc[2][2], 100 + st + du) && near(o.t1, 100 + st + du + 0.01); });
  ok(good, `${k}：和原来相同`);
}
// 设计走查 5：答错 = 单词go「答错」纸感（622、466 Hz 三角波 + 900 Hz 带通噪声），完成 = 「完成」水晶（四个钟声，各带两个泛音）
{
  const ac = fakeAC(); scheduleSound(ac, "wrong", 30);
  ok(ac.log.length === 2 && ac.log.every(o => o.type === "triangle") && ac.log[0].frequency.calls[0][1] === 622 && ac.log[1].frequency.calls[0][1] === 466 && ac.noise.length === 1, "答错：单词go 的「答错」（纸感）");
  const d = fakeAC(); scheduleSound(d, "done", 30);
  ok(d.log.length === 12 && [1568, 1976, 2349, 3136].every((f, i) => d.log[i * 3].frequency.calls[0][1] === f), "完成：单词go 的「完成」（水晶）");
  const all = [...ac.log, ...d.log].map(o => o.frequency.calls[0][1]);
  ok(all.every(f => f >= 400), "答错、完成的主体都在 400Hz 以上", all.join(","));
}
// 响度统一 + 限幅：每次放音先过总音量（系数 × 音量 / 30），再进 -6dB 限幅
{
  const r = {};
  for (const k of ["correct", "part", "wrong", "done"]) { const ac = fakeAC(); scheduleSound(ac, k, 30); r[k] = { g: ac.outs[0]?.gain.value, lim: ac.outs[0]?.to === ac.comp && ac.comp.threshold.value === -6 && ac.comp.to === ac.destination }; }
  ok(Object.entries(r).every(([k, v]) => near(v.g, GAIN[k]) && v.lim) && GAIN.correct === 1 && GAIN.wrong === 1.38 && GAIN.done === 0.84, "响度系数（答对 1、答错 1.38、完成 0.84，同单词go）+ -6dB 限幅", JSON.stringify(r));
}
// 音量：按设置缩放；0 静音
{
  const a60 = fakeAC(); scheduleSound(a60, "correct", 60);
  const a0 = fakeAC(); const n0 = scheduleSound(a0, "correct", 0);
  ok(near(a60.outs[0].gain.value, 2) && n0 === 0 && a0.log.length === 0, "音量 60 时总音量加倍；音量 0 不出声");
}
ok([...Object.keys(SOUNDS), ...Object.keys(FX)].sort().join() === "click,correct,done,navigate,off,on,part,tap,wrong", "音效表只有这 9 个音");
console.log(`\n共 ${pass + fail} 项：PASS ${pass} / FAIL ${fail}`);
process.exit(fail ? 1 : 0);
