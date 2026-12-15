// 知万物的提示音（#109）。每个音是一个振荡器：[波形, 开始秒, 起频, 终频, 时长秒, 峰值音量, 包络]。
// 峰值音量是音效音量为默认值 30 时的值，实际 = 峰值 × 音量 / 30；音量 0 = 静音。
// 包络：
//   btn（按钮互动 click / tap / on / off，按钮互动规格第 5 节，和试玩页相同）：频率在时长内指数滑到终频；音量从峰值指数降到 0.001，降音时长 = 时长 + 0.04 秒；振荡器在时长 + 0.05 秒停。
//   fb（答对音「欢快三连跳」，答对反馈试玩页候选 A）：8 毫秒升到峰值，在时长内指数降到 0.001；频率在时长的 80% 内滑到终频；振荡器在时长 + 0.02 秒停。
//   old（翻页、部分得分、答错、完成，沿用原来的声音）：10 毫秒升到峰值，在时长内降到 0.0001；振荡器在时长 + 0.01 秒停。
const old = (f, st, du, v) => ["sine", st, f, f, du, v, "old"];
export const SOUNDS = {
  click: [["triangle", 0, 880, 520, 0.05, 0.22, "btn"]],
  tap: [["sine", 0, 1200, 1000, 0.035, 0.12, "btn"]],
  on: [["sine", 0, 660, 990, 0.09, 0.16, "btn"]],
  off: [["sine", 0, 880, 560, 0.09, 0.14, "btn"]],
  correct: [["triangle", 0, 784, 784, 0.09, 0.2, "fb"], ["triangle", 0.08, 988, 988, 0.09, 0.2, "fb"], ["triangle", 0.16, 1175, 1175, 0.09, 0.2, "fb"], ["triangle", 0.24, 1568, 1568, 0.32, 0.22, "fb"]],
  navigate: [old(440, 0, 0.045, 0.045)],
  part: [old(660, 0.05, 0.11, 0.1), old(740, 0.18, 0.13, 0.1)],
  wrong: [old(220, 0.05, 0.13, 0.11), old(165, 0.2, 0.17, 0.11)],
  done: [old(660, 0, 0.1, 0.08), old(880, 0.12, 0.16, 0.08), old(1040, 0.32, 0.22, 0.08)],
};
// 在 ac（AudioContext）上排好 kind 这个音；vol 为设置里的音效音量（0～100）
export function scheduleSound(ac, kind, vol) {
  if (!vol) return 0;
  const now = ac.currentTime;
  let n = 0;
  for (const [w, st, f1, f2, du, peak, env] of SOUNDS[kind] || []) {
    // 按钮互动音、答对音照试玩页晚 10 毫秒开始；原来的音照旧从当前时刻开始
    const o = ac.createOscillator(), g = ac.createGain(), t = now + st + (env === "old" ? 0 : 0.01), v = Math.max(0.0002, peak * vol / 30);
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
    o.connect(g); g.connect(ac.destination); n++;
  }
  return n;
}
