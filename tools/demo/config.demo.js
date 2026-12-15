// Demo 版的云同步配置：测试用 Supabase 项目（和正式版完全分开的另一个项目）。这两个值是公开的。
// 还没建测试项目时留空：Demo 版只能离线使用（不能登录、不能同步、不能用 AI），不会碰正式版的数据。
// 构建脚本（build-site.mjs）不允许这里填正式版的项目。
window.APP_CONFIG = {
  SUPABASE_URL: "",
  SUPABASE_ANON_KEY: ""
};
