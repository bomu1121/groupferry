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
      return { ready: true, route: "remote", reason: "让远端执行端扫描微信会话" };
    }
    return {
      ready: false,
      route: "none",
      reason: "远端执行端现在是演练模式，不能扫描微信；请用 -Mode live -ConfirmLive 重启",
    };
  }
  if (liveAgents > 0) {
    return { ready: true, route: "local", reason: "让本机执行端扫描微信会话" };
  }
  return {
    ready: false,
    route: "none",
    reason: "先配置远程中继，并在微信所在电脑启动真实执行端",
  };
}
