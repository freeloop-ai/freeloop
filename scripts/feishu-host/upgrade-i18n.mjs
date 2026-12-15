// @ts-check
const en = {
  started: "FreeLoop upgrade requested",
  activated: "FreeLoop upgrade complete",
  failed: "FreeLoop upgrade failed",
  rolled_back: "FreeLoop upgrade failed, previous release restored",
  rollback_failed: "FreeLoop upgrade and recovery failed",
  unknown: "FreeLoop upgrade outcome unknown",
  running: "Running at completion",
  hot: "Hot reload",
  cold: "Cold restart",
};

/** @satisfies {typeof en} */
const zh = {
  started: "FreeLoop 已提交升级请求",
  activated: "FreeLoop 升级完成",
  failed: "FreeLoop 升级失败",
  rolled_back: "FreeLoop 升级失败，已回滚并恢复服务",
  rollback_failed: "FreeLoop 升级失败，回滚未能恢复服务",
  unknown: "FreeLoop 升级结果未能确认",
  running: "操作结束时运行版本",
  hot: "热升级",
  cold: "冷重启",
};

export function upgradeLabels(locale = process.env.FREELOOP_LOCALE || process.env.LC_ALL ||
    process.env.LC_MESSAGES || process.env.LANG || "en") {
  return /^zh(?:[-_.]|$)/i.test(locale) ? zh : en;
}
