#!/usr/bin/env bash
# =============================================================================
# Brain Hub — Remote Upgrade & Safe Rollback Controller (Sub2API-style ops)
# =============================================================================
# Commands:
#   status                         Show running version, health, and recent releases
#   backup [label]                 Create a consistent host-level DB snapshot copy
#   upgrade <vX.Y.Z|latest>        Pull image, backup DB, switch container, verify health,
#                                  and automatically roll back if health check fails
#   rollback [vX.Y.Z] [--restore-backup <file.db>]
#                                  Safely roll back to previous or specified release
#   process-queue                  Execute Web UI queued upgrade/rollback (used by systemd)
#   install-systemd                Install & enable zero-polling systemd.path updater
# =============================================================================

set -euo pipefail

DEPLOY_DIR="${BRAIN_HUB_DEPLOY_DIR:-$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)}"
COMPOSE_FILE="${DEPLOY_DIR}/docker-compose.yml"
ENV_FILE="${DEPLOY_DIR}/.env"
DATA_DIR="${DEPLOY_DIR}/data"
BACKUPS_DIR="${DATA_DIR}/backups"
OPS_DIR="${DATA_DIR}/ops"
STATE_DIR="${DEPLOY_DIR}/state"
HISTORY_FILE="${STATE_DIR}/history.jsonl"
PENDING_FILE="${OPS_DIR}/pending-action.json"
RESULT_FILE="${OPS_DIR}/last-result.json"
LOCK_FILE="${STATE_DIR}/ops.lock"

GITHUB_REPO="${BRAIN_HUB_GITHUB_REPO:-Yueyanc/brain-hub}"
IMAGE_REPO="${BRAIN_HUB_IMAGE_REPO:-ghcr.io/yueyanc/brain-hub}"
CONTAINER_UID="${BRAIN_HUB_CONTAINER_UID:-1000}"
HEALTH_TIMEOUT_SECONDS="${BRAIN_HUB_HEALTH_TIMEOUT:-45}"

mkdir -p "${BACKUPS_DIR}" "${OPS_DIR}" "${STATE_DIR}"

log_info() { echo "[brain-hub-ctl] [INFO] $*"; }
log_warn() { echo "[brain-hub-ctl] [WARN] $*" >&2; }
log_err()  { echo "[brain-hub-ctl] [ERR ] $*" >&2; }

ensure_permissions() {
  chown -R "${CONTAINER_UID}:${CONTAINER_UID}" "${DATA_DIR}" 2>/dev/null || true
}

read_env_var() {
  local key="$1"
  local default_val="${2:-}"
  if [[ -f "${ENV_FILE}" ]]; then
    local val
    val="$(grep -E "^${key}=" "${ENV_FILE}" | tail -n 1 | cut -d'=' -f2- || true)"
    if [[ -n "${val}" ]]; then
      echo "${val}"
      return
    fi
  fi
  echo "${default_val}"
}

set_env_var() {
  local key="$1"
  local value="$2"
  touch "${ENV_FILE}"
  local tmp="${ENV_FILE}.tmp.$$"
  if grep -qE "^${key}=" "${ENV_FILE}"; then
    awk -v k="${key}" -v v="${value}" '
      BEGIN { replaced = 0 }
      $0 ~ "^" k "=" { print k "=" v; replaced = 1; next }
      { print }
      END { if (!replaced) print k "=" v }
    ' "${ENV_FILE}" > "${tmp}"
  else
    cat "${ENV_FILE}" > "${tmp}"
    echo "${key}=${value}" >> "${tmp}"
  fi
  chmod 600 "${tmp}"
  mv "${tmp}" "${ENV_FILE}"
}

get_health_url() {
  local bind_addr
  bind_addr="$(read_env_var BRAIN_HUB_BIND_ADDR "127.0.0.1:3670")"
  local port="${bind_addr##*:}"
  echo "http://127.0.0.1:${port}/api/health"
}

validate_semver_tag() {
  local tag="$1"
  if [[ ! "${tag}" =~ ^v[0-9]+\.[0-9]+\.[0-9]+([.-][0-9A-Za-z.-]+)?$ ]]; then
    log_err "Invalid release tag '${tag}'. Expected vX.Y.Z"
    return 1
  fi
}

resolve_latest_tag() {
  local latest
  latest="$(curl -fsSL -H "Accept: application/vnd.github+json" \
    "https://api.github.com/repos/${GITHUB_REPO}/releases/latest" | jq -r '.tag_name // empty')"
  if [[ -z "${latest}" ]]; then
    log_err "Failed to fetch latest GitHub Release tag from ${GITHUB_REPO}"
    return 1
  fi
  validate_semver_tag "${latest}"
  echo "${latest}"
}

get_running_version() {
  local health_url
  health_url="$(get_health_url)"
  local ver
  ver="$(curl -fsS --max-time 3 "${health_url}" 2>/dev/null | jq -r '.version // empty' || true)"
  if [[ -n "${ver}" ]]; then
    echo "${ver}"
    return
  fi
  local img
  img="$(read_env_var BRAIN_HUB_IMAGE "${IMAGE_REPO}:latest")"
  echo "${img##*:}"
}

wait_for_healthy() {
  local expected_version="$1"
  local health_url
  health_url="$(get_health_url)"
  local elapsed=0

  while (( elapsed < HEALTH_TIMEOUT_SECONDS )); do
    local resp
    resp="$(curl -fsS --max-time 3 "${health_url}" 2>/dev/null || true)"
    if [[ -n "${resp}" ]]; then
      local ok ver
      ok="$(echo "${resp}" | jq -r '.ok // false' 2>/dev/null || echo "false")"
      ver="$(echo "${resp}" | jq -r '.version // empty' 2>/dev/null || true)"
      if [[ "${ok}" == "true" ]]; then
        if [[ -z "${expected_version}" || "${expected_version}" == "latest" || "${ver}" == "${expected_version}" ]]; then
          log_info "Health check passed (version=${ver})"
          return 0
        fi
      fi
    fi
    sleep 2
    elapsed=$((elapsed + 2))
  done
  return 1
}

create_host_backup() {
  local label="${1:-auto}"
  local current_ver
  current_ver="$(get_running_version)"
  local db_file="${DATA_DIR}/brain-hub.db"
  if [[ ! -f "${db_file}" ]]; then
    echo ""
    return 0
  fi

  local ts
  ts="$(date -u +%Y-%m-%dT%H-%M-%SZ)"
  local safe_ver="${current_ver//[^a-zA-Z0-9._-]/-}"
  local safe_label="${label//[^a-zA-Z0-9._-]/-}"
  local filename="brain-hub-${safe_ver}-${safe_label}-${ts}.db"
  local dest="${BACKUPS_DIR}/${filename}"

  if command -v sqlite3 >/dev/null 2>&1; then
    sqlite3 "${db_file}" ".backup '${dest}'"
  else
    cp -p "${db_file}" "${dest}"
  fi
  ensure_permissions
  # Keep latest 15 backups
  ls -1t "${BACKUPS_DIR}"/*.db 2>/dev/null | tail -n +16 | xargs -r rm -f || true
  echo "${filename}"
}

restore_db_backup() {
  local backup_filename="$1"
  local clean_name
  clean_name="$(basename "${backup_filename}")"
  local src="${BACKUPS_DIR}/${clean_name}"
  if [[ ! -f "${src}" ]]; then
    log_err "Backup file not found: ${src}"
    return 1
  fi
  log_info "Stopping container before restoring database snapshot ${clean_name}..."
  docker compose -f "${COMPOSE_FILE}" stop brain-hub >/dev/null 2>&1 || true
  rm -f "${DATA_DIR}/brain-hub.db-wal" "${DATA_DIR}/brain-hub.db-shm"
  cp -p "${src}" "${DATA_DIR}/brain-hub.db"
  ensure_permissions
}

write_result() {
  local id="$1"
  local action="$2"
  local from_ver="$3"
  local target_ver="$4"
  local status="$5"
  local message="$6"
  local backup_file="${7:-}"
  local restore_file="${8:-}"
  local requested_at="${9:-$(date -u +%Y-%m-%dT%H:%M:%SZ)}"
  local finished_at
  finished_at="$(date -u +%Y-%m-%dT%H:%M:%SZ)"

  local tmp="${RESULT_FILE}.tmp.$$"
  jq -n \
    --arg id "${id}" \
    --arg action "${action}" \
    --arg fromVersion "${from_ver}" \
    --arg targetVersion "${target_ver}" \
    --arg status "${status}" \
    --arg message "${message}" \
    --arg backupFile "${backup_file}" \
    --arg restoreBackupFile "${restore_file}" \
    --arg requestedAt "${requested_at}" \
    --arg finishedAt "${finished_at}" \
    '{
      id: $id,
      action: $action,
      fromVersion: $fromVersion,
      targetVersion: $targetVersion,
      status: $status,
      message: $message,
      backupFile: (if $backupFile == "" then null else $backupFile end),
      restoreBackupFile: (if $restoreBackupFile == "" then null else $restoreBackupFile end),
      requestedAt: $requestedAt,
      finishedAt: $finishedAt
    }' > "${tmp}"
  mv "${tmp}" "${RESULT_FILE}"
  ensure_permissions
}

record_history() {
  local action="$1"
  local from_ver="$2"
  local target_ver="$3"
  local status="$4"
  local image="$5"
  local backup_file="${6:-}"
  jq -cn \
    --arg ts "$(date -u +%Y-%m-%dT%H:%M:%SZ)" \
    --arg action "${action}" \
    --arg fromVersion "${from_ver}" \
    --arg targetVersion "${target_ver}" \
    --arg status "${status}" \
    --arg image "${image}" \
    --arg backupFile "${backup_file}" \
    '{timestamp:$ts,action:$action,fromVersion:$fromVersion,targetVersion:$targetVersion,status:$status,image:$image,backupFile:$backupFile}' \
    >> "${HISTORY_FILE}"
}

perform_switch() {
  local action="$1"          # upgrade | rollback
  local target_tag="$2"
  local op_id="${3:-cli_$(date +%s)}"
  local existing_backup="${4:-}"
  local restore_backup="${5:-}"
  local requested_at="${6:-$(date -u +%Y-%m-%dT%H:%M:%SZ)}"

  validate_semver_tag "${target_tag}"

  local prev_image prev_version target_image
  prev_image="$(read_env_var BRAIN_HUB_IMAGE "${IMAGE_REPO}:latest")"
  prev_version="$(get_running_version)"
  target_image="${IMAGE_REPO}:${target_tag}"

  log_info "Starting ${action}: ${prev_version} (${prev_image}) -> ${target_tag} (${target_image})"

  # 1. Pre-pull target image BEFORE touching live container
  if ! docker pull "${target_image}"; then
    local err_msg="拉取目标镜像 ${target_image} 失败，当前运行容器未受影响"
    log_err "${err_msg}"
    write_result "${op_id}" "${action}" "${prev_version}" "${target_tag}" "failed" "${err_msg}" "${existing_backup}" "${restore_backup}" "${requested_at}"
    record_history "${action}" "${prev_version}" "${target_tag}" "failed" "${target_image}" "${existing_backup}"
    return 1
  fi

  # 2. Ensure pre-change DB snapshot exists
  local backup_file="${existing_backup}"
  if [[ -z "${backup_file}" ]]; then
    backup_file="$(create_host_backup "pre-${action}-${target_tag}")"
  fi
  log_info "Safety backup snapshot: ${backup_file:-none (fresh DB)}"

  # 3. Optional DB restore during explicit rollback
  if [[ "${action}" == "rollback" && -n "${restore_backup}" ]]; then
    restore_db_backup "${restore_backup}"
  fi

  # 4. Update .env image pin and recreate container
  set_env_var "BRAIN_HUB_IMAGE" "${target_image}"
  docker compose -f "${COMPOSE_FILE}" up -d --no-deps --force-recreate brain-hub

  # 5. Verify new container health + version match
  if wait_for_healthy "${target_tag}"; then
    local ok_msg="已成功${action/upgrade/升级}至 ${target_tag}（快照：${backup_file:-无}）"
    [[ "${action}" == "rollback" ]] && ok_msg="已安全回退至 ${target_tag}"
    log_info "${ok_msg}"
    write_result "${op_id}" "${action}" "${prev_version}" "${target_tag}" "succeeded" "${ok_msg}" "${backup_file}" "${restore_backup}" "${requested_at}"
    record_history "${action}" "${prev_version}" "${target_tag}" "succeeded" "${target_image}" "${backup_file}"
    return 0
  fi

  # 6. AUTOMATIC SAFETY ROLLBACK on failed health check!
  log_err "Health check failed for ${target_tag}! Initiating automatic safety rollback to ${prev_image}..."
  set_env_var "BRAIN_HUB_IMAGE" "${prev_image}"
  if [[ -n "${backup_file}" && -f "${BACKUPS_DIR}/${backup_file}" ]]; then
    restore_db_backup "${backup_file}"
  fi
  docker compose -f "${COMPOSE_FILE}" up -d --no-deps --force-recreate brain-hub

  if wait_for_healthy "${prev_version}"; then
    local rb_msg="目标版本 ${target_tag} 健康检查未通过，已自动安全回退至 ${prev_version} 并恢复快照"
    log_warn "${rb_msg}"
    write_result "${op_id}" "${action}" "${prev_version}" "${target_tag}" "rolled_back" "${rb_msg}" "${backup_file}" "${restore_backup}" "${requested_at}"
    record_history "${action}" "${prev_version}" "${target_tag}" "rolled_back" "${prev_image}" "${backup_file}"
    return 1
  else
    local fatal_msg="目标版本 ${target_tag} 与回退版本 ${prev_version} 均未通过健康检查，请立即排查容器日志"
    log_err "${fatal_msg}"
    write_result "${op_id}" "${action}" "${prev_version}" "${target_tag}" "failed" "${fatal_msg}" "${backup_file}" "${restore_backup}" "${requested_at}"
    record_history "${action}" "${prev_version}" "${target_tag}" "failed" "${prev_image}" "${backup_file}"
    return 1
  fi
}

cmd_status() {
  local health_url
  health_url="$(get_health_url)"
  echo "=== Brain Hub Deployment Status ==="
  echo "Deploy Dir   : ${DEPLOY_DIR}"
  echo "Pinned Image : $(read_env_var BRAIN_HUB_IMAGE "${IMAGE_REPO}:latest")"
  echo "Health URL   : ${health_url}"
  echo -n "Live Health  : "
  curl -fsS --max-time 3 "${health_url}" 2>/dev/null || echo "UNREACHABLE"
  echo ""
  echo "=== Recent Release History ==="
  if [[ -f "${HISTORY_FILE}" ]]; then
    tail -n 8 "${HISTORY_FILE}"
  else
    echo "(no history yet)"
  fi
  echo "=== Recent DB Snapshots ==="
  ls -lh "${BACKUPS_DIR}"/*.db 2>/dev/null | tail -n 8 || echo "(no snapshots yet)"
}

cmd_upgrade() {
  local target="${1:-latest}"
  if [[ "${target}" == "latest" ]]; then
    target="$(resolve_latest_tag)"
  fi
  perform_switch "upgrade" "${target}"
}

cmd_rollback() {
  local target=""
  local restore_backup=""

  while [[ $# -gt 0 ]]; do
    case "$1" in
      --restore-backup)
        restore_backup="${2:-}"
        shift 2
        ;;
      *)
        if [[ -z "${target}" ]]; then
          target="$1"
        fi
        shift
        ;;
    esac
  done

  if [[ -z "${target}" ]]; then
    # Auto-pick last previous version from history.jsonl
    if [[ -f "${HISTORY_FILE}" ]]; then
      target="$(jq -r 'select(.status == "succeeded") | .fromVersion' "${HISTORY_FILE}" | grep -E '^v[0-9]+\.[0-9]+\.[0-9]+' | tail -n 1 || true)"
    fi
    if [[ -z "${target}" ]]; then
      log_err "请指定回退版本号，例如：$0 rollback v0.1.0"
      exit 1
    fi
  fi

  perform_switch "rollback" "${target}" "cli_rb_$(date +%s)" "" "${restore_backup}"
}

cmd_process_queue() {
  if [[ ! -f "${PENDING_FILE}" ]]; then
    exit 0
  fi

  exec 9>"${LOCK_FILE}"
  if ! flock -n 9; then
    log_warn "Another ops task is already running; skipping."
    exit 0
  fi

  local payload
  payload="$(cat "${PENDING_FILE}")"
  local op_id action target_ver backup_file restore_file requested_at
  op_id="$(echo "${payload}" | jq -r '.id // empty')"
  action="$(echo "${payload}" | jq -r '.action // empty')"
  target_ver="$(echo "${payload}" | jq -r '.targetVersion // empty')"
  backup_file="$(echo "${payload}" | jq -r '.backupFile // empty')"
  restore_file="$(echo "${payload}" | jq -r '.restoreBackupFile // empty')"
  requested_at="$(echo "${payload}" | jq -r '.requestedAt // empty')"

  # Mark as running so UI displays active state
  local running_tmp="${PENDING_FILE}.running.$$"
  echo "${payload}" | jq '.status = "running"' > "${running_tmp}"
  mv "${running_tmp}" "${PENDING_FILE}"
  ensure_permissions

  set +e
  if [[ "${action}" == "upgrade" || "${action}" == "rollback" ]]; then
    perform_switch "${action}" "${target_ver}" "${op_id}" "${backup_file}" "${restore_file}" "${requested_at}"
  else
    log_err "Unknown queued action: ${action}"
  fi
  set -e

  rm -f "${PENDING_FILE}"
  ensure_permissions
}

cmd_install_systemd() {
  if ! command -v systemctl >/dev/null 2>&1; then
    log_err "systemctl not found on this host."
    exit 1
  fi

  cat > /etc/systemd/system/brain-hub-updater.service <<EOF
[Unit]
Description=Brain Hub Safe Upgrade & Rollback Runner
After=docker.service
Requires=docker.service

[Service]
Type=oneshot
WorkingDirectory=${DEPLOY_DIR}
Environment=BRAIN_HUB_DEPLOY_DIR=${DEPLOY_DIR}
ExecStart=${DEPLOY_DIR}/brain-hub-ctl.sh process-queue
EOF

  cat > /etc/systemd/system/brain-hub-updater.path <<EOF
[Unit]
Description=Watch Brain Hub Web UI Upgrade/Rollback Queue

[Path]
PathExists=${PENDING_FILE}
Unit=brain-hub-updater.service

[Install]
WantedBy=multi-user.target
EOF

  date -u +"ready %Y-%m-%dT%H:%M:%SZ" > "${OPS_DIR}/updater.ready"
  ensure_permissions

  systemctl daemon-reload
  systemctl enable --now brain-hub-updater.path
  log_info "Installed and enabled brain-hub-updater.path (zero-polling host watcher)."
}

case "${1:-status}" in
  status)
    cmd_status
    ;;
  backup)
    snap="$(create_host_backup "${2:-manual}")"
    log_info "Created backup: ${snap}"
    ;;
  upgrade)
    shift
    cmd_upgrade "$@"
    ;;
  rollback)
    shift
    cmd_rollback "$@"
    ;;
  process-queue)
    cmd_process_queue
    ;;
  install-systemd)
    cmd_install_systemd
    ;;
  *)
    echo "Usage: $0 {status|backup|upgrade <vX.Y.Z|latest>|rollback [vX.Y.Z] [--restore-backup file.db]|install-systemd}"
    exit 1
    ;;
esac
