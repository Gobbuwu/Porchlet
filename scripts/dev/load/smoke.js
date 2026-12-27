// Local load smoke test (issue 240). Local stack and `next start` only; never point it at a hosted
// project (free-plan limits). Usage: see scripts/dev/load/README.md.
import http from "k6/http";
import { check } from "k6";

const BASE = __ENV.BASE_URL || "http://127.0.0.1:3000";
if (!/^http:\/\/(127\.0\.0\.1|localhost)[:/]/.test(BASE)) throw new Error("local only");
const COOKIE = __ENV.COOKIE, WID = __ENV.WID, PID = __ENV.PID;
const stage = (vus) => [{ duration: "20s", target: vus }, { duration: "30s", target: vus }];
const MAX = Number(__ENV.MAX_VUS || 500);

export const options = {
  scenarios: {
    ramp: {
      executor: "ramping-vus",
      stages: [...stage(10), ...stage(100), ...stage(MAX), { duration: "10s", target: 0 }],
    },
  },
  thresholds: { http_req_failed: ["rate<0.01"], http_req_duration: ["p(95)<1500"] },
};

export default function smoke() {
  const headers = { Cookie: COOKIE };
  const pages = [["health", "/api/health", false], ["login", "/login", false], ["workspaces", "/w", true],
    ["workspace", `/w/${WID}`, true], ["project", `/w/${WID}/p/${PID}`, true]];
  for (const [name, path, auth] of pages) {
    const r = http.get(BASE + path, { headers: auth ? headers : {}, tags: { page: name }, redirects: 0 });
    check(r, { [`${name} 200`]: (x) => x.status === 200 });
  }
}
