import assert from "node:assert/strict";
import {
  humanizeGroupSyncError,
  resolveSyncAvailability,
} from "../src/lib/syncAvailability.ts";

const cases = [
  {
    name: "remote live relay is ready",
    state: { onlineLiveAgents: 0, relayAgentOnline: true, relayAgentMode: "live" },
    ready: true,
    route: "remote"
  },
  {
    name: "remote simulated relay is rejected",
    state: { onlineLiveAgents: 0, relayAgentOnline: true, relayAgentMode: "simulated" },
    ready: false,
    route: "none"
  },
  {
    name: "local live runner works without a relay",
    state: { onlineLiveAgents: 1, relayAgentOnline: false },
    ready: true,
    route: "local"
  },
  {
    name: "local live runner wins over a simulated relay",
    state: { onlineLiveAgents: 2, relayAgentOnline: true, relayAgentMode: "simulated" },
    ready: false,
    route: "none"
  },
  {
    name: "no runner means no sync",
    state: { onlineLiveAgents: 0, relayAgentOnline: false },
    ready: false,
    route: "none"
  },
  {
    name: "negative or corrupted counts are clamped",
    state: { onlineLiveAgents: -3, relayAgentOnline: false },
    ready: false,
    route: "none"
  }
];

for (const item of cases) {
  const result = resolveSyncAvailability(item.state);
  assert.equal(result.ready, item.ready, item.name);
  assert.equal(result.route, item.route, item.name);
  assert.ok(result.reason.length > 0, `${item.name}: reason missing`);
}

console.log(`sync availability: ${cases.length} cases passed`);

assert.match(
  humanizeGroupSyncError("群同步失败：未找到微信 4.x 主窗口（是否已登录？）"),
  /读取登录状态/,
  "missing WeChat window becomes actionable login guidance"
);
assert.match(
  humanizeGroupSyncError("执行端超过 3 分钟没有回应；请确认执行端在线后重试"),
  /超过 3 分钟/,
  "timeout becomes an explicit retry message"
);
assert.match(
  humanizeGroupSyncError("群同步失败：微信提示存储空间已满，群同步被弹窗阻断"),
  /磁盘空间不足/,
  "storage blocker becomes actionable guidance"
);
assert.match(
  humanizeGroupSyncError("群同步失败：没有找到「选择一个已有群」"),
  /群选择器已经打开/,
  "picker read failures do not imply the account has no groups"
);
assert.equal(
  humanizeGroupSyncError("自定义错误"),
  "自定义错误",
  "unknown errors retain their detail"
);
console.log("sync error feedback: 5 cases passed");
