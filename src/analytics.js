import { inject } from "@vercel/analytics";

function startAnalytics() {
  inject();
}

function scheduleAnalytics() {
  if ("requestIdleCallback" in window) requestIdleCallback(startAnalytics, { timeout: 2000 });
  else startAnalytics();
}

if (document.readyState === "complete") scheduleAnalytics();
else window.addEventListener("load", scheduleAnalytics, { once: true });
