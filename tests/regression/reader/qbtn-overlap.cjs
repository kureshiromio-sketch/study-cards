// ☰ 遮挡和对齐检查：320/360/390/412 宽下，各页第一块内容的文字和控件不与右上角 ☰ 重叠、卡片同宽、☰ 在最上层（亮度遮罩不压暗）；书架各行 ⋯ 和进度条对齐、设置首页箭头对齐、空书架文字居中。用法：仓库根目录起服务器后 node tests/regression/reader/qbtn-overlap.cjs
const { chromium } = require('playwright');
(async () => {
  const b = await chromium.launch(); const res = {};
  for (const w of [320, 360, 390, 412]) {
    const ctx = await b.newContext({ viewport: { width: w, height: 760 }, deviceScaleFactor: 2 }); const pg = await ctx.newPage();
    const errs = []; pg.on('pageerror', e => errs.push(e.message));
    const B = 'http://localhost:8765/reader/';
    await pg.goto(B); await pg.evaluate(() => localStorage.setItem('sd_settings', JSON.stringify({ trMode: 'ondemand', aiOn: true, keys: {}, brightness: 60 })));
    await pg.reload(); await pg.waitForTimeout(300);
    const check = async (name) => pg.evaluate(() => {
      const q = document.querySelector('#qbtn').getBoundingClientRect(); const first = document.querySelector('#view > *');
      const hit = [];
      const els = [first, ...first.querySelectorAll('*')].filter(e => e.matches('a,button,span,label,h3,b,select,input,textarea,div.muted,.empty') && e.getClientRects().length);
      for (const e of els) for (const r of (e.matches('select,input,textarea,button') ? e.getClientRects() : (() => { const g = document.createRange(); g.selectNodeContents(e); return g.getClientRects(); })())) {
        // text nodes only matter: check text-bearing leaf or controls
        const leaf = !e.children.length || e.matches('select,input,textarea,button');
        if (!leaf) continue;
        const c = e.closest('#rstat')?.getBoundingClientRect(); const R = c ? { left: Math.max(r.left, c.left), right: Math.min(r.right, c.right), top: r.top, bottom: r.bottom } : r; // #rstat 溢出部分被裁掉，按可见区域算
        if (R.right > q.left && R.left < q.right && R.bottom > q.top && R.top < q.bottom) hit.push((e.id || e.className || e.tagName) + ':' + (e.textContent || '').trim().slice(0, 10));
      }
      const cards = [...document.querySelectorAll('#view > .card, #view > .ui-setlist')].map(c => Math.round(c.getBoundingClientRect().width));
      const top = document.elementFromPoint(q.left + q.width / 2, q.top + q.height / 2);
      return { hit, widths: [...new Set(cards)], onTop: !!top?.closest('#qbtn') };
    });
    res[w] = {};
    res[w].emptyShelf = await check();
    const emp = await pg.evaluate(() => { const e = document.querySelector('#view .empty'); const g = document.createRange(); g.selectNodeContents(e.firstChild); const r = g.getBoundingClientRect(); const a = e.querySelector('a').getBoundingClientRect(); return Math.abs((r.left + r.width / 2) - (a.left + a.width / 2)); });
    if (emp > 2) res[w].emptyShelf.align = 'empty text off-center ' + emp;
    await pg.goto(B + '#/import'); await pg.waitForTimeout(300); res[w].import = await check();
    await pg.fill('#paste', Array.from({ length: 30 }, (_, i) => `これはとても長い${i}番目の文で、ここに何か書いてあります。`).join('')); await pg.fill('#ttl', 'とても長いタイトルの本でございますよ本当に長いです'); await pg.click('#go'); await pg.waitForURL(/read/); await pg.waitForTimeout(800);
    res[w].read = await check();
    if (w === 320) await pg.screenshot({ path: (process.env.SHOTS || '/tmp/') + 'q-read-320.png' });
    await pg.goto(B + '#/import'); await pg.waitForTimeout(300); await pg.fill('#paste', 'This is one. This is two.'); await pg.click('#go'); await pg.waitForURL(/read/); await pg.waitForTimeout(500);
    await pg.goto(B + '#/'); await pg.waitForTimeout(300); res[w].shelf = await check();
    const sh = await pg.evaluate(() => [...document.querySelectorAll('#view > .book-row')].map(c => [Math.round(c.querySelector('.more-btn').getBoundingClientRect().right), Math.round(c.querySelector('.bar-mini').getBoundingClientRect().width)].join('/')));
    if (new Set(sh).size !== 1) res[w].shelf.align = 'book rows differ ' + sh.join(' ');
    if (w === 320) await pg.screenshot({ path: (process.env.SHOTS || '/tmp/') + 'q-home-320.png' });
    await pg.goto(B + '#/settings'); await pg.waitForTimeout(300); res[w].hub = await check();
    const ch = await pg.evaluate(() => [...document.querySelectorAll('#view .ui-setrow .ui-chev')].map(c => Math.round(c.getBoundingClientRect().left)));
    if (new Set(ch).size !== 1) res[w].hub.align = 'chevrons differ ' + ch.join(' ');
    for (const s of ['translate', 'display', 'sound', 'account']) { await pg.goto(B + '#/settings/' + s); await pg.waitForTimeout(300); res[w][s] = await check(); }
    if (w === 360) { await pg.goto(B + '#/settings/display'); await pg.waitForTimeout(300); await pg.screenshot({ path: (process.env.SHOTS || '/tmp/') + 'q-display-360.png' }); }
    res[w].errs = errs;
    await ctx.close();
  }
  const bad = [];
  for (const [w, pages] of Object.entries(res)) for (const [p, r] of Object.entries(pages)) { if (p === 'errs') { if (r.length) bad.push(w + ' errs ' + r); continue; } if (r.hit.length || r.widths.length > 1 || !r.onTop || r.align) bad.push(`${w} ${p} ${JSON.stringify(r)}`); }
  console.log(bad.length ? bad.join('\n') : 'ALL OK'); await b.close(); process.exit(bad.length ? 1 : 0);
})();
