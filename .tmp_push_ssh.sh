#!/usr/bin/env bash
set -euo pipefail
cd "D:/项目/github/DSH模型测速插件"

echo "== 1. 提交身份 =="
git config user.name "ESC丶12"
git config user.email "110282558+yjwffgsfm@users.noreply.github.com"

echo "== 2. 远端切 SSH =="
git remote set-url origin git@github.com:yjwffgsfm/dsh-model-benchmark.git
git remote -v

echo "== 3. 暂存 =="
git add -A
git status --short

echo "== 4. 提交 =="
git commit -m "feat: DSH 模型测速插件初版（TTFT / 生成速度 / 缓存命中，右侧栏面板）" || echo "(无改动可提交)"

echo "== 5. 推送 =="
GIT_SSH_COMMAND="ssh -o BatchMode=yes -o StrictHostKeyChecking=accept-new" git push -u origin main

echo "== 6. 结果 =="
git log --oneline -3
git status -sb
