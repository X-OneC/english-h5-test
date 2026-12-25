# 口语判定服务（服务端 Pronunciada）

2026-12-25 l 拍板：判定转服务端，端侧模型下载链下线。本目录是生产判定服务的
全部源码与部署件，上线后 main 冻结，后续变更走分支规范。

## 组成

- `judge_server.py` — 判定服务本体（标准库 HTTP + pronunciada 1.4.1，
  单进程多线程、评分并发 4、有界队列、判完即删、只记元数据日志）
- `courses.json` — 服务端权威课程文本（72 课 431 句），由 `gen_courses.mjs`
  从 `speak/lesson-pXXX.js` 生成；改课程后必须重新生成并随服务一起部署
- `judge-server.service` — systemd 单元（User=www-data、MemoryMax=1100M）
- `nginx-judge.snippet.conf` — nginx `/api/judge/` 反代片段（read 站 443 块）

## 部署（ECS 101.133.106.42）

目录 `/opt/judge-server/`（venv、源码、courses.json、pron-cache/ 模型缓存）：

1. `python3 -m venv /opt/judge-server/venv && /opt/judge-server/venv/bin/pip install pronunciada==1.4.1`
   （pip 走清华/阿里镜像；**模型不在 pip 包里**，把本机
   `~/.cache/pronunciada/models/` 整个拷到 `/opt/judge-server/pron-cache/models/`，
   ECS 直连 HuggingFace 挂死，禁止首次请求现下载）
2. 源码与 courses.json 放到 `/opt/judge-server/`，属主 www-data
3. `judge-server.service` 装到 `/etc/systemd/system/`，`systemctl enable --now judge-server`
4. nginx 加片段后 `nginx -t && systemctl reload nginx`
5. 验证：`curl 127.0.0.1:8793/readyz` 为 ready；公网带 Referer
   `https://read.lumeny.cn/` 请求 `https://read.lumeny.cn/api/judge/v1/judge`

## 口径备忘

- 分数口径与原端侧 `speak/pron-judge.mjs` adaptResult 逐项对齐（内容门 +
  完整度闸门 + SNR<10 噪声豁免），原型已验 kid 五句逐项差 0
- 限频：每 IP 30 次/分钟、600 次/日、在途 ≤2（规格内测值 10/分、100/日会
  误伤整套课 QA，故放宽，见 judge_server.py 头注）
- 录音零落盘：请求体内存解析、nginx `client_body_buffer_size 2m` +
  `proxy_request_buffering off`；日志（journald）只有分数元数据
