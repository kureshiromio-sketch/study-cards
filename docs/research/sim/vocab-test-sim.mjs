// 词汇量测试估计精度的蒙特卡洛模拟（教研，探索性）。只用 wordgo/core.js 的纯逻辑和合成数据，不读任何用户数据。
// 运行：仓库根目录 node docs/research/sim/vocab-test-sim.mjs
import * as C from "../../../wordgo/core.js";
// 合成词库：每段词数 = 段宽（真实词库里可抽词数会少一些，只看相对误差）
const pools = C.BANDS.map(([a,b],i)=>Array.from({length:b-a+1},(_,k)=>`w${i}_${k}`));
const fakes = Array.from({length:40},(_,k)=>`fake${k}`);
const rankOf = w => { const [i,k]=w.slice(1).split("_").map(Number); return C.BANDS[i][0]+k; };
function run(V, falseYes, seed, verifyAcc=0.75){
  // 模拟学习者：词频排名 r 的认识概率 = 1/(1+exp((r-V)/(0.25V)))；假词误报率 falseYes；
  // 自评“认识”但其实不认识的比例 = falseYes（过度自信），抽查时真认识的答对，不认识的按 25% 猜中
  const T = C.newTest(pools, fakes, seed); const R = C.rng(seed*7+1);
  let it, n=0;
  while((it=C.nextTestItem(T,pools))){
    n++; if(n>500) break;
    if(it.fake){ C.answerTest(T,it,R()<falseYes); continue; }
    const p=1/(1+Math.exp((rankOf(it.w)-V)/(0.25*V))); const knows=R()<p;
    const yes = knows || R()<falseYes;
    let ver; if(yes && R()<C.TEST.verifyP){ ver = knows ? true : R()<0.25; }
    C.answerTest(T,it,yes,ver);
  }
  // 真值：期望认识数
  let truth=0; pools.forEach(pl=>pl.forEach(w=>{truth+=1/(1+Math.exp((rankOf(w)-V)/(0.25*V)));}));
  const e=C.estimate(T); return {truth,est:e.est,lo:e.lo,hi:e.hi,n:e.answered,q:e.quality};
}
for (const V of [1500,3000,6000,10000]) for (const fy of [0,0.1,0.2]) {
  const rs=[]; for(let s=1;s<=400;s++) rs.push(run(V,fy,s*104729));
  const truth=rs[0].truth; const ests=rs.map(r=>r.est).sort((a,b)=>a-b);
  const mean=ests.reduce((a,b)=>a+b)/ests.length; const sd=Math.sqrt(ests.reduce((a,b)=>a+(b-mean)**2,0)/ests.length);
  const cover=rs.filter(r=>r.lo<=truth&&truth<=r.hi).length/rs.length;
  const items=rs.reduce((a,r)=>a+r.n,0)/rs.length;
  console.log(`V=${V} 误报=${fy} 真值=${Math.round(truth)} 估计均值=${Math.round(mean)} 偏差=${Math.round((mean-truth)/truth*100)}% SD=${Math.round(sd)}(${Math.round(sd/truth*100)}%) P5–P95=${ests[20]}–${ests[380]} 区间覆盖率=${Math.round(cover*100)}% 平均题数=${items.toFixed(0)}`);
}
