# Ringo 编配听评与排序训练

评分 App 读取冻结的产品候选包和原照片工作台的完整听评 ZIP。评审通过浏览器播放包里的 WAV 或 MP3。冻结由产品离线合成路径完成，因此评审端只需候选包，无需 SoundFont 或百炼账号。

## 生成和冻结产品候选

1. 在本地准备 `cases.json`。同一个画面或非常接近的意图使用相同 `familyId`。一轮正式评审先用 6 组校准，再逐批建立约 50 组。测试素材保留在研究目录。

   ```json
   {
     "cases": [
       {"id":"text-84","familyId":"lofi-text","title":"稀疏鼓点","text":"84 BPM，Lo-fi，鼓稀疏"},
       {"id":"image-96","familyId":"night-image","title":"夜景","text":"96 BPM，轻鼓","image":"night.jpg"}
     ]
   }
   ```

   `image` 是相对于 `cases.json` 的文件路径，也可以使用绝对路径。每个测试意图都要有不同的 `id`。

2. 在开发机用现有服务端环境配置调用真实百炼。研究命令会为每组尝试生成四套可用且不同的候选，报告阶段、用量和失败项。输出 JSON 含研究素材，留在本机研究目录。发生部分失败时命令返回非零，仍写入成功的组和失败清单。

   ```sh
   node --env-file=.env.server.local scripts/generate-review-drafts.js /path/to/cases.json /path/to/drafts.json
   ```

3. 同时运行 `npm run dev:api` 和 `npm run dev`，配置本机 SoundFont 路径。打开 Vite 终端给出的地址，访问 `/arranger-demo/scripts/review-export.html`。选草稿 JSON，输入本机 Demo 口令，下载冻结 ZIP。导出页用与 Jam 试听相同的四轨快照，调用产品离线 WAV 合成，缺少所需音源时直接报告。首轮建议每批 6–10 组，减轻浏览器内存压力。草稿 JSON 及导出的 ZIP 用访问受限的研究目录存放。

4. 每包根目录的 `manifest.json` 标识 `ringo-jam-v1`，记录目录、SoundFont 哈希、特征和渲染版本。每个候选附四轨谱面与 WAV，文件和池身份均有 SHA-256。两台评审机器应导入同一份冻结包。先用训练工具验证全部音频与谱面，再分发候选。

   ```sh
   node scripts/train-decision.js verify --pack /path/to/ringo-jam-1.zip --pack /path/to/ringo-jam-2.zip
   ```

## 评审与导出

在仓库根目录运行下面的本地 HTTP 服务。访问 `http://127.0.0.1:8766/standalone/photo-review/`。

```sh
python3 -m http.server 8766 --bind 127.0.0.1
```

各评审选择唯一匿名编号，导入包，以 A、B、C、D 随机顺序试听，填写三个维度及首选、可接受项或整池拒绝。相同编号和候选包会恢复固定盲听顺序、已保存评分和本机草稿。提交后点击「导出我的评分 JSONL」。组织者将各评审导出的文件与冻结候选包放在一起。历史照片 ZIP 保留原试听顺序与记录格式，旧在线照片工具仍可连原有共享主机配置。

## 冻结切分和本机训练

先使用两条输入准备包，然后冻结切分。完整数据集以约 35 组开发训练、15 组固定留出为目标。分组按 `familyId` 整体切分，一个家族只在一侧。训练报告以实际样本数计。

```sh
node scripts/train-decision.js split --pack /path/to/ringo-jam-1.zip --pack /path/to/ringo-jam-2.zip --out /path/to/split-v1
node scripts/train-decision.js train --pack /path/to/ringo-jam-1.zip --pack /path/to/ringo-jam-2.zip --split /path/to/split-v1/split.json --ratings /path/to/listener-a.jsonl --ratings /path/to/listener-b.jsonl --out /path/to/ranker-v1
```

训练输出 `weights.json`、`split.json`、`report.json`、合并评分与成对偏好记录。评分接入会报告重复、未知、版本冲突和无法解析的行。训练以首选高于可接受、可接受高于未选为明确偏好，同级项保留并列，整池拒绝单列。报告用同一留出候选池比较千问原序、固定权重和训练权重。达到 15 个冻结且已评的留出案例，首选命中提升且前三可用率持平或提升时，报告才建议使用训练权重。启用时按部署说明上传版本化文件并设置 `RINGO_DECISION_WEIGHTS_PATH`。

## PMF 汇总

导出受邀测试的 `pmf-events.jsonl`，在开发机运行汇总。实际编辑率以提交的不同任务为分母，包含失败和取消。七日回访以已有完整观察期的参与者为分母。记录包含匿名事件和计数，不需要原始提示词或素材。

```sh
node scripts/summarize-pmf.js /path/to/pmf-events.jsonl
```
