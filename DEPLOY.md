# 永久在线部署

## GitHub Pages（已配置）

`static-api.js` 会在 GitHub Pages 等静态托管环境中接管 `/api/*`：

- 模型列表、文本流式生成、生图请求由浏览器直接请求你填写的公开 API。
- DOCX 导出、DOCX 文本提取、HTML 文本提取在浏览器本地完成。
- 上游 API 必须支持浏览器 CORS。若浏览器提示跨域错误，请使用支持 CORS 的 API，或改用下方 Render 方案。

静态版的数据仍保存在当前浏览器 localStorage / IndexedDB 中。切换域名前请先导出作品。

## Render（可选，完整 Node 代理）

仓库包含 `render.yaml`，可以部署完整的 `server.js`：

1. 登录 Render → New → Blueprint，连接本仓库。
2. 可选填写 `DUDU_ACCESS_TOKEN`，设置公网访问口令。用户名固定为 `dudu`。
3. 部署后使用 Render 提供的 HTTPS 地址。

免费实例空闲后会休眠，首次打开可能需要等待几十秒；电脑关机后网站仍可访问。