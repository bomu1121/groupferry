import assert from "node:assert/strict";
import { resolveSyncAvailability } from "../src/lib/syncAvailability.ts";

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
