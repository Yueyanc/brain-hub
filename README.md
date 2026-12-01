# Brain Hub

单用户、可私有部署的 **个人任务与 AI 中枢**。以三栏任务看板（**计划 / 执行中 / 已完成**）为核心工作台，打通飞书消息通知、本机 Antigravity 执行节点与类 Sub2API 的远程安全升级/回退版本系统。

## 核心能力

- **三栏拖拽看板（计划 / 执行中 / 已完成）**：跨端 SSE 实时同步、快捷录入、SQLite FTS5 + 中文全文检索。
- **拖拽完成 → 触发后续流程**：
  - 飞书通知指定联系人或群聊（支持本人身份 / 机器人身份，默认弹窗确认可微调文案，也支持单任务自动发送）；
  - 触发本机 Antigravity / AI 执行下一步、自动派生下游任务卡或调用 Webhook；
  - 原子 CAS 防连点重发 + 幂等防来回拖动重复骚扰 + 拖出自动取消草稿。
- **飞书实时同步、云文档知识库与自动建卡（v0.2）**：
  - 双模式实时事件监听（云端 OpenAPI 官方 `WSClient` 长连接，本机 `lark-cli event consume`）+ 游标断点续传的定时增量消息/文档同步；
  - 飞书消息与云文档（支持粘贴 `/docx/` 或 `/wiki/` 链接一键抓取）统一落盘到本地 SQLite + FTS5/中文全文索引，并自动作为「大脑对话」的上下文知识库；
  - 智能过滤“收到/好的”等寒暄，当收到私聊派活、群聊 `@我` 派活或 `/task` 指令时自动建卡推入「计划」栏，并自动预绑「完成后回复飞书」确认触发器。
- **大脑对话指挥台**：支持 `/task 标题 #标签 !high` 秒级建卡，结合已同步的飞书消息与云文档检索问答，经由加密 WSS 连接本机 Antigravity 节点自动推卡上板。
- **远程升级与安全回退系统**：
  - CI/CD 在推送 `vX.Y.Z` tag 时自动运行全量校验、构建不可变版本镜像 `ghcr.io/yueyanc/brain-hub:vX.Y.Z` 并发布 GitHub Release；
  - 升级/回退前自动执行 SQLite `VACUUM INTO` 热快照备份；
  - 宿主机 `brain-hub-ctl.sh` + 零轮询 `systemd.path` 守护执行拉镜 → 重建 → `/api/health` 版本健康检查，失败自动回退上一版本并恢复快照；
  - 支持在 Web「设置 → 版本管理」一键升级/回退，也支持服务器命令行操作。

## 快速启动（本机开发）

```bash
pnpm install
pnpm check
pnpm dev
```

启动本机 Antigravity 执行节点：

```bash
pnpm dev:node
```

## 生产 Docker 部署与版本运维

```bash
# 服务器目录（如 /opt/brain-hub）
cp deploy/docker-compose.prod.yml /opt/brain-hub/docker-compose.yml
cp deploy/brain-hub-ctl.sh /opt/brain-hub/brain-hub-ctl.sh
chmod +x /opt/brain-hub/brain-hub-ctl.sh
cp .env.example /opt/brain-hub/.env

# 启用 Web UI 一键升级 / 安全回退守护
/opt/brain-hub/brain-hub-ctl.sh install-systemd

# 常用版本命令
/opt/brain-hub/brain-hub-ctl.sh status
/opt/brain-hub/brain-hub-ctl.sh upgrade v0.1.1
/opt/brain-hub/brain-hub-ctl.sh rollback v0.1.0
```
