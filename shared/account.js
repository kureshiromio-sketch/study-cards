// 四个 App 共用的账号区：未登录时显示 Google 登录、邮箱登录、注册、忘记密码；已登录时显示账号、密码设置、同步、退出。
// 用法：renderAccount(容器, store, { toast, sound, onSync, onLogout, onChange, ai, aiDefaultModel, onAISaved })
//   ai：shared/ai.js 的 createAI 实例。传了就在已登录的账号区下面显示「AI 服务」一节（服务商、API 密钥、模型、上限、用量），
//   三个用 AI 的 App 都放在这里；App 专属的 AI 选项（书读目标语言等）留在各 App 自己的设置页。
//   sound(kind)：kind 为 click / success / error，由各 App 映射到自己的音效（音量和静音沿用 App 的设置）。
//   onSync / onLogout 由各 App 自己处理（退出前的确认、提示文字各 App 不同）；onChange 在登录状态变化后调用（App 重新渲染设置页）。
// 登录成功后的数据归属核对、锁定、暂存都在 store 里（onAuthStateChange → adopt），这里只调 store 的方法。

import { renderAISettings } from "./ai.js";

const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

const GOOGLE_SVG = `<svg width="18" height="18" viewBox="0 0 48 48" aria-hidden="true"><path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"/><path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"/><path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"/><path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"/></svg>`;

const CSS = `
.acc{display:flex;flex-direction:column;gap:10px}
.acc label{display:block;margin:0 0 4px}
.acc input{width:100%;box-sizing:border-box}
.acc .acc-google{display:flex;align-items:center;justify-content:center;gap:10px;width:100%;background:#fff;color:#1f1f1f;border:1px solid #dadce0;font-weight:600}
.acc .acc-google:disabled{opacity:.6}
.acc .acc-or{display:flex;align-items:center;gap:10px;color:var(--muted,#888);font-size:13px}
.acc .acc-or::before,.acc .acc-or::after{content:"";flex:1;height:1px;background:var(--line,#ddd)}
.acc .acc-btns{display:flex;gap:10px}
.acc .acc-btns>*{flex:1}
.acc .acc-links{display:flex;justify-content:space-between}
.acc .acc-link{background:none;border:0;padding:4px 0;color:var(--accent,#2563eb);font-size:14px;align-self:flex-start;cursor:pointer;width:auto}
.acc .acc-title{font-weight:600}
.acc .acc-email{word-break:break-all}
.acc-ai{margin-top:18px;padding-top:14px;border-top:1px solid var(--line,#ddd)}
.acc-ai label{display:block;margin:8px 0 4px}
.acc-ai input,.acc-ai select{width:100%;box-sizing:border-box}
`;
function ensureCss() {
  if (document.getElementById("acc-css")) return;
  const st = document.createElement("style"); st.id = "acc-css"; st.textContent = CSS; document.head.appendChild(st);
}

const ERR = [
  [/link is invalid or has expired|otp_expired|expired/i, "链接无效或已过期，请重新发送"],
  [/Invalid login credentials/i, "邮箱或密码不正确"],
  [/Email not confirmed/i, "邮箱尚未验证，请先点击验证邮件中的链接"],
  [/User already registered/i, "该邮箱已注册"],
  [/Password should be at least/i, "密码至少需要 6 位"],
  [/rate limit|too many/i, "操作过于频繁，请稍后再试"],
  [/provider is not enabled|Unsupported provider/i, "Google 登录尚未启用"],
  [/New password should be different/i, "新密码不能与原密码相同"],
  [/Failed to fetch|NetworkError|timeout/i, "网络连接失败"],
];
export const authMessage = e => { const m = e?.message || String(e || ""); for (const [r, t] of ERR) if (r.test(m)) return t; return m; };

export function renderAccount(el, store, opts = {}) {
  ensureCss();
  const snd = k => { try { opts.sound?.(k); } catch {} };
  // 失败提示配错误音，成功提示配成功音
  const fail = (m, ms) => { snd("error"); opts.toast?.(m, ms || 4000); };
  const ok = (m, ms) => { snd("success"); opts.toast?.(m, ms); };
  const done = () => opts.onChange?.();

  if (!store.sb) { el.innerHTML = `<div class="acc"><div class="muted">云同步未配置</div></div>`; return; }

  if (store.user) {
    const isGoogle = store.providers().includes("google"), hasPw = store.providers().includes("email");
    el.innerHTML = `<div class="acc">
      <div><div class="muted">${isGoogle && !hasPw ? "Google 账号" : "账号"}</div><div class="acc-email"><b>${esc(store.user.email)}</b></div></div>
      <details ${store.recovery ? "open" : ""}><summary>${store.recovery ? "设置新密码" : hasPw ? "修改密码" : "设置密码"}</summary>
        <div class="acc" style="margin-top:10px">
          <div><label for="acc-npw">新密码</label><input id="acc-npw" type="password" autocomplete="new-password" minlength="6"></div>
          <div><label for="acc-npw2">确认新密码</label><input id="acc-npw2" type="password" autocomplete="new-password" minlength="6"></div>
          <button id="acc-setpw">保存</button>
        </div>
      </details>
      <div class="acc-btns"><button id="sync" class="secondary">立即同步</button><button id="logout" class="ghost">退出登录</button></div>
    </div>${opts.ai ? `<div class="acc-ai"><div class="acc-title">AI 服务</div><div id="ai-box"></div></div>` : ""}`;
    el.querySelector("#acc-setpw").onclick = async e => {
      snd("click");
      const a = el.querySelector("#acc-npw").value, b = el.querySelector("#acc-npw2").value;
      if (a.length < 6) return fail("密码至少需要 6 位");
      if (a !== b) return fail("两次输入的密码不一致");
      e.target.disabled = true;
      const { error } = await store.updatePassword(a);
      e.target.disabled = false;
      if (error) return fail("保存失败：" + authMessage(error), 5000);
      ok("密码已更新"); done();
    };
    el.querySelector("#sync").onclick = () => { snd("click"); opts.onSync?.(); };
    el.querySelector("#logout").onclick = () => { snd("click"); opts.onLogout?.(); };
    if (opts.ai) {
      const box = el.querySelector("#ai-box");
      // 从服务器读到最新状态后重画这一节；用户已经在填写（改过内容或焦点在里面）时不重画，免得把正在输入的密钥清掉
      let touched = false;
      const touch = () => { touched = true; };
      box.addEventListener("input", touch); box.addEventListener("change", touch);
      const paintAI = () => { touched = false; renderAISettings(box, opts.ai, { toast: opts.toast, sound: opts.sound, defaultModel: opts.aiDefaultModel, onSaved: () => { touched = false; opts.onAISaved?.(); } }); };
      paintAI();
      const off = opts.ai.subscribe?.(() => {
        if (!box.isConnected) return off?.();
        if (touched || box.contains(document.activeElement) || box.querySelector("#ai-key")?.value) return;
        paintAI();
      });
      if (!opts.ai.fresh?.(5000)) opts.ai.refresh().catch(() => {});
    }
    return;
  }

  let mode = "login"; // login | signup | reset
  const paint = () => {
    const pw = mode !== "reset";
    el.innerHTML = `<div class="acc">
      ${mode === "login" ? `<button id="acc-google" class="acc-google">${GOOGLE_SVG}<span>使用 Google 账号登录</span></button><div class="acc-or">或</div>` : `<div class="acc-title">${mode === "signup" ? "注册" : "重设密码"}</div>`}
      <div><label for="em">邮箱</label><input id="em" type="email" autocomplete="username" inputmode="email"></div>
      ${pw ? `<div><label for="pw">密码</label><input id="pw" type="password" autocomplete="${mode === "signup" ? "new-password" : "current-password"}" minlength="6"></div>` : ""}
      ${mode === "login" ? `<button id="login">登录</button>
        <div class="acc-links"><button id="acc-to-signup" class="acc-link" type="button">注册</button><button id="acc-to-reset" class="acc-link" type="button">忘记密码</button></div>`
      : mode === "signup" ? `<button id="acc-signup">注册</button><button id="acc-back" class="acc-link" type="button">返回登录</button>`
      : `<button id="acc-reset">发送重设密码邮件</button><button id="acc-back" class="acc-link" type="button">返回登录</button>`}
    </div>`;
    const $ = s => el.querySelector(s);
    const email = () => $("#em").value.trim();
    const busy = async (btn, fn) => { snd("click"); btn.disabled = true; try { await fn(); } finally { if (btn.isConnected) btn.disabled = false; } };
    $("#acc-google")?.addEventListener("click", e => busy(e.currentTarget, async () => {
      const { error } = await store.loginWithGoogle();
      if (error) fail("登录失败：" + authMessage(error), 5000);
    }));
    $("#login")?.addEventListener("click", e => busy(e.currentTarget, async () => {
      if (!email() || !$("#pw").value) return fail("请输入邮箱和密码");
      const { error } = await store.login(email(), $("#pw").value);
      if (error) return fail("登录失败：" + authMessage(error), 4000);
      ok("已登录"); done();
    }));
    $("#acc-signup")?.addEventListener("click", e => busy(e.currentTarget, async () => {
      if (!email()) return fail("请输入邮箱");
      if ($("#pw").value.length < 6) return fail("密码至少需要 6 位");
      const r = await store.signup(email(), $("#pw").value);
      if (r.error) return fail("注册失败：" + authMessage(r.error), 5000);
      if (r.confirm) { ok("验证邮件已发送，请点击邮件中的链接完成注册", 6000); mode = "login"; return paint(); }
      ok("已注册并登录"); done();
    }));
    $("#acc-reset")?.addEventListener("click", e => busy(e.currentTarget, async () => {
      if (!email()) return fail("请输入邮箱");
      const { error } = await store.resetPassword(email());
      if (error) return fail("发送失败：" + authMessage(error), 5000);
      ok("重设密码邮件已发送，请点击邮件中的链接设置新密码", 7000); mode = "login"; paint();
    }));
    const go = m => () => { snd("click"); const v = email(); mode = m; paint(); $("#em").value = v; };
    $("#acc-to-signup")?.addEventListener("click", go("signup"));
    $("#acc-to-reset")?.addEventListener("click", go("reset"));
    $("#acc-back")?.addEventListener("click", go("login"));
  };
  paint();
}
