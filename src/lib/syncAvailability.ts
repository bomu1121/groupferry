export interface SyncRunnerState {
  onlineLiveAgents: number;
  relayAgentOnline: boolean;
  relayAgentMode?: string;
}

export interface SyncAvailability {
  ready: boolean;
  route: "remote" | "local" | "none";
  reason: string;
}

export function humanizeGroupSyncError(message: string): string {
  const detail = message.trim();
  if (/未找到微信.*主窗口|是否已登录|微信未登录/i.test(detail)) {
    return "没有读到微信群。微信主窗口不可见，请先读取登录状态，再重新同步。";
  }
  if (/没有找到微信登录窗口/i.test(detail)) {
    return "没有找到微信窗口。请确认远端微信已经启动并处于登录状态。";
  }
  if (/存储空间已满|磁盘空间已满|存储空间不足|磁盘空间不足/i.test(detail)) {
    return "执行端磁盘空间不足，微信因此挡住了群列表。执行端启动时会自动清理可重建缓存；空间仍然不足时，请清理执行端后再同步。";
  }
  if (/没有找到「选择一个已有群」|没有找到「发起群聊」|群选择器/i.test(detail)) {
    return "微信群选择器已经打开，但这次没有读到群列表。请保持微信主窗口可见后重试。";
  }
  if (/超过 3 分钟没有回应|一直没有响应/i.test(detail)) {
    return "执行端超过 3 分钟没有返回结果。请确认桌面已解锁，然后重新同步。";
  }
  if (/结果回传失败|请求检查跳过|网络|连接/i.test(detail)) {
    return "执行端已经响应，但同步结果没有返回宿主。请检查连接后重试。";
  }
  return detail;
}

/**
 * Group sync runs on a real runner only. A remote relay agent must be live;
 * a local live runner is equally valid, but the panel used to gate solely on
 * the relay, which disabled the button for local setups and allowed it for a
 * simulated remote runner.
 */
export function resolveSyncAvailability(state: SyncRunnerState): SyncAvailability {
  const liveAgents = Math.max(0, Number(state.onlineLiveAgents) || 0);
  if (state.relayAgentOnline) {
    if (state.relayAgentMode === "live") {
      return { ready: true, route: "remote", reason: "让远端执行端读取微信完整群列表" };
    }
    return {
      ready: false,
      route: "none",
      reason: "远端执行端现在是演练模式，不能扫描微信；请用 -Mode live -ConfirmLive 重启",
    };
  }
  if (liveAgents > 0) {
    return { ready: true, route: "local", reason: "让本机执行端读取微信完整群列表" };
  }
  return {
    ready: false,
    route: "none",
    reason: "先配置远程中继，并在微信所在电脑启动真实执行端",
  };
}
