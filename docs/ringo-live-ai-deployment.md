# Ringo 真实 AI Demo

同一仓库有两个构建。GitHub Pages 使用 `npm run build`，提供静态 Jam 和创作。受邀版本使用 `npm run build:demo`，由 Node 在同源 `/arranger-demo/` 提供页面和 `/arranger-demo/api/`。浏览器控制实时音频、音色、项目保存及编辑。Node 验证访客会话、调用百炼并返回谱面。

## 本机

使用 Node 22（至少 22.12）并执行 `npm ci`。将 `.env.server.example` 复制成 Git 忽略的 `.env.server.local`，在本机填写变量。百炼 Key 和 Demo 邀请口令分别填写。日常开发分两个终端运行。

```sh
npm run dev:api
npm run dev
```

打开 `http://localhost:5173/arranger-demo/`。Vite 将 `/arranger-demo/api/` 转给 `127.0.0.1:3001`。环境变量 `RINGO_PUBLIC_ORIGIN` 要与浏览器地址栏的协议、主机及端口一致。
`RINGO_SOUNDFONT_PATH` 填工作台已有 `GeneralUser-GS.sf2` 的绝对路径。发布资源前运行下面两项检查。

```sh
python3 scripts/check-sf2-catalog.py "/path/to/GeneralUser-GS.sf2"
node scripts/check-gs-soundfont.mjs "/path/to/GeneralUser-GS.sf2"
```

第一项将 287 条 Bank/Program 与音源内的可用键域核对。第二项对 287 条预置逐项验证实际补丁身份和 PCM 发声。对于本地生产构建彩排，执行以下命令并固定使用 `http://localhost:3001/arranger-demo/`。

```sh
npm run build:demo
RINGO_PUBLIC_ORIGIN=http://localhost:3001 node --env-file=.env.server.local server/index.js
```

在同一个浏览器配置和本地地址中在线生成并保存路演备用 Jam 工程。配置本机 SF2 和现有 WAV 资源后断网复验播放、编辑及重开。浏览器按来源保存工程，本机地址和 Render 上的工程各自独立。

## Render 免费受邀版

1. 在新加坡创建 Node Web Service，连接已验收的发布分支，选择 Free。关闭自动部署，健康检查填 `/healthz`。构建命令填 `npm ci --include=dev && npm run build:render-free`，启动命令填 `npm start`。
2. 配置 `NODE_VERSION=22.22.0` 和 `RINGO_SOUNDFONT_PATH=.ringo-render-assets/generaluser-gs-9575028c.sf2`。构建脚本会从作者的固定 Git 版本下载音色库和授权说明，分别校验 SHA-256，再构建受邀页面。音色库随服务部署，由受会话保护的音色 API 提供。
3. 在 **Environment** 中填写 `DASHSCOPE_API_KEY`、与该 Key 同业务空间和地域的 `DASHSCOPE_BASE_URL`、`DASHSCOPE_MODEL=qwen3.8-flash` 和访客口令 `RINGO_DEMO_ACCESS_CODE`。选择 **Save and deploy**，然后检查 `/healthz`、`/readyz` 和 `/arranger-demo/`。
4. 免费实例闲置会休眠。保持 `RINGO_DATA_DIR` 未设置，匿名 PMF 事件文件留到有持久盘的版本。Jam 工程仍保存在浏览器。

## Render 常驻受邀版

1. 将已验收的代码提交连接到 Render Web Service。可使用仓库中的 `render.yaml`，也可新建一个新加坡 Node Web Service。选择 0.5 CPU／512 MB 常驻实例，挂载 1 GB 磁盘至 `/var/data`，关闭自动部署，使用 `/healthz`。构建命令是 `npm ci --include=dev && npm run build:demo`，启动命令是 `npm start`。
2. 在服务的 **Environment** 里填写 `DASHSCOPE_API_KEY`、`DASHSCOPE_BASE_URL` 和 `RINGO_DEMO_ACCESS_CODE`。百炼 Key 来自正在使用的百炼业务空间。API 地址须同地域并以 `/compatible-mode/v1` 结尾，例如 `https://<WorkspaceId>.ap-southeast-1.maas.aliyuncs.com/compatible-mode/v1`。默认模型 `qwen3.8-flash`。访客只需要独立的 Demo 口令。
3. `RINGO_DATA_DIR` 填 `/var/data/ringo`，`RINGO_SOUNDFONT_PATH` 填 `/var/data/ringo/assets/generaluser-gs-9575028c.sf2`。通过 Render 的 SSH/SCP 上传匹配音色目录的 SF2 和原始授权说明。先将 SF2 上传到同目录的临时文件，在服务端校验 SHA-256，再重命名成正式文件。预期 SHA-256 是 `9575028c7a1f589f5770fccc8cff2734566af40cd26ed836944e9a5152688cfe`。
4. 启动或重启服务后检查 `/healthz` 和 `/readyz`。前者确认进程在运行。后者须返回 200 且模型配置、访问口令、音色库三项为真。业务就绪检查只确认配置和资产，真实千问能力由下方试跑验证。
5. 用 Render HTTPS 地址打开 `/arranger-demo/`。部署后记录当前 Git SHA、上一个合格 SHA、音色库哈希和测试结果。出现故障时手动部署上一合格 SHA，使用当前运行变量。保留回滚代码引用的音色文件版本。带持久盘服务的重部署会短暂停机，请避开集中试用和路演。

轮换 Key 时先创建新 Key，在 Render 修改变量并选 **Save and deploy**，用文字真实生成一轮，再撤销旧 Key。正式验收过的 `weights.json` 可放到 `/var/data/ringo/`，配置 `RINGO_DECISION_WEIGHTS_PATH` 并重启。文件缺失、版本不符或系数无效会回退固定权重。

- [Render 环境变量](https://render.com/docs/configure-environment-variables)
- [Render SSH/SCP 和持久盘](https://render.com/docs/disks)
- [百炼 API Key](https://help.aliyun.com/zh/model-studio/get-api-key)
- [百炼兼容 API](https://help.aliyun.com/zh/model-studio/qwen-api-via-openai-chat-completions)

将真实受邀链接放到静态版构建时，可配置公开变量 `VITE_RINGO_DEMO_URL` 指向 Render 的 `/arranger-demo/`。该变量只包含公开地址。

## 发布验收

- 在工作区执行 `npm test`、`npm run lint`、`npm run build`、`npm run build:demo` 和 Pages 产物检查。
- 用受邀者的实际网络试两个输入。文字用「84 BPM，Lo-fi，鼓稀疏」。图片加「96 BPM，轻鼓」。两种各需三套有效候选并听到实际音色。选择非首位候选进 Jam，编辑四轨并重开。
- 测未登录、错误口令、跨会话访问、超限图片、取消、超时及并发上限。上传解析与模型任务分别限流，每类同时允许全站 3 个、每会话 1 个。校验页面、WAV、浏览器 worker、模型文件和 WASM MIME。播放已验证预置并复跑现有哼唱。
- 用本地真实 HTTP 运行 API 回归时执行 `RINGO_TEST_HTTP=1 node --test tests/arrangement_api.test.js`。测试使用假模型响应和测试凭证。
- 日常导出 `RINGO_DATA_DIR/pmf-events.jsonl`。文件包含匿名试用编号、任务标识、事件、时间及已允许的指标字段。任务结果存内存，服务重启后需要重新生成。部署日志记录用量与耗时。
