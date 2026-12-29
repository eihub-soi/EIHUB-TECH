// Repeatable k6 load-test plan for EI HUB TECH (100 -> 100,000 VU staged ramp)
// IMPORTANT: Run ONLY against an isolated local/approved target. Never run 100K VUs against Production without explicit approval.
import http from "k6/http";
import { check, sleep } from "k6";

const BASE_URL = __ENV.BASE_URL || "http://127.0.0.1:8787";
const AUTH_TOKEN = __ENV.AUTH_TOKEN || "";

export const options = {
  scenarios: {
    staged_ramp: {
      executor: "ramping-vus",
      startVUs: 0,
      stages: [
        { duration: "1m", target: 100 },
        { duration: "2m", target: 500 },
        { duration: "2m", target: 1000 },
        { duration: "3m", target: 5000 },
        { duration: "3m", target: 10000 },
        { duration: "3m", target: 25000 },
        { duration: "3m", target: 50000 },
        { duration: "5m", target: 100000 },
        { duration: "2m", target: 0 },
      ],
      gracefulRampDown: "30s",
    },
  },
  thresholds: {
    http_req_duration: ["p(95)<500", "p(99)<1200"],
    http_req_failed: ["rate<0.001"],
  },
};

export default function () {
  const headers = AUTH_TOKEN ? { Authorization: `Bearer ${AUTH_TOKEN}` } : {};
  const health = http.get(`${BASE_URL}/api/health`);
  check(health, { "health 200": (r) => r.status === 200 });

  if (AUTH_TOKEN) {
    const comps = http.get(`${BASE_URL}/api/components?limit=25`, { headers });
    check(comps, { "components 200": (r) => r.status === 200 });

    const prof = http.get(`${BASE_URL}/api/profiles`, { headers });
    check(prof, { "profile 200": (r) => r.status === 200 });
  }

  sleep(Math.random() * 4 + 3); // 3-7s user think time
}
