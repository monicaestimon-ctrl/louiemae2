/** Capture immediately after Lighthouse returns, before report I/O. Browser protocol
 * latency remains between the return and this observation; this is not an atomic
 * snapshot of Lighthouse's internal measurement endpoint. */
export async function captureRouteReadiness(page, route) {
  return page.$$(route.readySelector);
}

/** Inspect the audited tab without reloading it or accepting a late ready marker. */
export async function inspectRouteHealth(page, route, markers) {
  const readyAtAuditEnd = markers.length === 1;
  // content-visibility:auto excludes off-screen sections from innerText. Reveal
  // the existing ready section after measurement, then inspect rendered content.
  // A section that only becomes ready after scrolling must not rescue this run.
  if (readyAtAuditEnd) {
    await markers[0].scrollIntoView();
    await page.evaluate(() => new Promise(resolve => globalThis.requestAnimationFrame(() => globalThis.requestAnimationFrame(resolve))));
  }
  const markerVisible = readyAtAuditEnd && await markers[0].isVisible();
  const body = await page.$eval('body', element => element.innerText);
  const requiredTextPresent = body.includes(route.requiredText);
  const failureContentPresent = /Something went wrong|temporarily unavailable|Opening House of Louie Mae|restocked\. Please/i.test(body);
  return {
    readyAtAuditEnd,
    markerVisible,
    requiredTextPresent,
    failureContentPresent,
    ok: markerVisible && requiredTextPresent && !failureContentPresent,
  };
}

/** Classify a known public recovery state without retaining any page text. */
export async function readinessTimeoutReason(page, route) {
  if (route.id !== 'holm-home') return 'readiness-marker-timeout';
  return page.$eval('body', body => {
    const status = body.querySelector('#root main[aria-labelledby="holm-recovery-title"] [role="status"]');
    if (status?.textContent?.startsWith('No products are available to browse right now.'))
      return 'holm-catalog-empty';
    return status ? 'holm-recovery' : 'readiness-marker-timeout';
  }).catch(() => 'readiness-marker-timeout');
}
