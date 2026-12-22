#!/usr/bin/env bash
set -euo pipefail

TARGET_BRANCH="${1:-}"
if [[ -z "$TARGET_BRANCH" ]]; then
  echo "用法: $0 <target-branch>" >&2
  exit 2
fi

if [[ "$TARGET_BRANCH" == -* ]] || ! git check-ref-format --branch "$TARGET_BRANCH" >/dev/null 2>&1; then
  echo "目标分支名称无效：$TARGET_BRANCH" >&2
  exit 2
fi

if ! git rev-parse --is-inside-work-tree >/dev/null 2>&1; then
  echo "当前目录不是 Git 仓库。" >&2
  exit 2
fi

GIT_DIR="$(git rev-parse --git-dir)"
STATE_FILE="$GIT_DIR/shapi-merge-current-to-target-state"
if [[ ! -f "$STATE_FILE" || -L "$STATE_FILE" ]]; then
  echo "缺少状态文件：${STATE_FILE}。拒绝 reset，避免误删本地目标分支提交。" >&2
  exit 2
fi

target_branch="$(git config --file "$STATE_FILE" --get merge.targetBranch || true)"
target_commit="$(git config --file "$STATE_FILE" --get merge.targetCommit || true)"
merge_mode="$(git config --file "$STATE_FILE" --get merge.mode || true)"
if [[ "$merge_mode" != "merge" || -z "$target_branch" || -z "$target_commit" ]]; then
  echo "状态文件无效，拒绝 reset。" >&2
  exit 2
fi
if [[ "$target_commit" != "${2:-}" || ! "$target_commit" =~ ^([a-f0-9]{40}|[a-f0-9]{64})$ ]]; then
  echo "请核对本轮合并提交，拒绝处理其他版本。" >&2
  exit 3
fi
if [[ "${target_branch:-}" != "$TARGET_BRANCH" ]]; then
  echo "状态文件目标分支是 ${target_branch:-空}，当前请求取消 ${TARGET_BRANCH}，拒绝。" >&2
  exit 2
fi

# Never reset or check out a worktree. Restore only this merge's first parent,
# using the reviewed commit as a compare-and-swap guard.
before="$(git config --file "$STATE_FILE" --get merge.originTargetBefore)"
if [[ "$(git rev-parse --verify "$target_commit^1")" != "$before" ]]; then
  echo "合并前的目标提交不符，拒绝取消。" >&2
  exit 3
fi
worktrees="$(git worktree list --porcelain)"
if grep -Fxq "branch refs/heads/$TARGET_BRANCH" <<<"$worktrees"; then
  echo "目标分支正在工作区中使用，拒绝取消。" >&2
  exit 3
fi
git update-ref -m "shapi: cancel reviewed merge" "refs/heads/$TARGET_BRANCH" "$before" "$target_commit"
rm -f "$STATE_FILE"
echo "已取消本地 ${TARGET_BRANCH} 合并；未修改工作区及远端。"
