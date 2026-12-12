# kuromoji（日语分词）

书读、单词go 共用的日语分词库，在手机本地运行，不联网分词。

- `kuromoji.js`：kuromoji.js 0.1.2（Apache-2.0，见 `LICENSE-2.0.txt`）。`loadArrayBuffer` 改过一处：服务器已经解压过时不再二次解压。
- `dict/`：配套词典，12 个文件，约 18 MB。

用法和缓存：

- 加载入口是 `shared/kuromoji.js` 的 `loadKuromoji()`，调用时才下载。不要在各 App 里另写加载代码，也不要把这些文件加进 `sw.js` 的 `SHELL`（首次安装不下载）。
- 手机上的缓存只有一份，名字 `vendor-kuromoji-v1`，由各 App 的 `sw.js` 里「共用的日语分词库缓存」一段管理，这一段在 `reader/sw.js` 和 `wordgo/sw.js` 里必须逐字相同。
- `loadKuromoji()` 下载前会先问接管页面的 `sw.js` 认不认识这份缓存（共用段负责回答），不认识就等新版接管，最多等 10 秒。所以用这个入口的 App，`sw.js` 必须带共用段。
- 缓存是「下载一次一直用」。以后如果要换词典或分词库的内容，必须同时把两个 `sw.js` 里的缓存名改成新的版本（`-v2`），否则已安装的用户拿不到新文件。
- 2026-12 之前这些文件在 `reader/vendor/` 下。说明见 [docs/adr/0001-共用的大文件放根目录-vendor.md](../../docs/adr/0001-共用的大文件放根目录-vendor.md)。
