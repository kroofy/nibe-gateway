import assert from "node:assert/strict";

// The host simulator has no Pi boot slots. Stub only the updater and the
// restarts in a dedicated tab. The daemon's signed A/B tests use real files.
export async function checkUpdates(context, expect) {
  const page = await context.newPage();
  try {
    const { version } = await (await context.request.get("/health")).json();
    const latest = { version, url: "https://github.com/kroofy/nibe-gateway/releases", newer: true,
      asset_size: 12_000_000, os_asset_size: 55_000_000, os_newer: true };
    const remote = { enabled: true, current_version: "0.1.39", os_version: "0.1.39", latest };
    const state = { phase: "complete", os: { running: "b", staged: null, state: { phase: "idle" } } };
    const health = { ready: true, version: "0.1.39", process_instance: "old", os_version: "0.1.39" };
    const actions = [];
    await page.route("**/health", route => route.fulfill({ json: health }));
    await page.route("**/api/v1/updates/**", route => {
      const req = route.request();
      const path = new URL(req.url()).pathname.split("/updates/")[1];
      if (path === "status") return route.fulfill({ json: { available: true, state } });
      if (path === "remote") return route.fulfill({ json: remote });
      actions.push([path, req.method(), req.postDataJSON()]);
      if (path === "os/stage") state.os.staged = version;
      if (path === "remote/stage") {
        Object.assign(state, { phase: "staged", version });
        return route.fulfill({ json: { available: true, state } });
      }
      return route.fulfill({ json: { accepted: true } });
    });
    await page.goto("/#updates");
    await expect(page.getByText(/Install the app first/)).toBeVisible();
    state.os.combined = true;
    latest.os_asset_size = null;
    latest.os_newer = false;
    await page.reload();
    await expect(page.getByText(/missing a compatible OS bundle/)).toBeVisible();
    await expect(page.getByRole("button", { name: /^Install app/ })).toHaveCount(0);

    latest.os_asset_size = 55_000_000;
    latest.os_newer = true;
    await page.reload();
    const install = page.getByRole("button", { name: "Install app and OS " + version });
    await expect(install).toBeEnabled();
    await page.setViewportSize({ width: 390, height: 844 });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    page.once("dialog", dialog => dialog.dismiss());
    await install.click();
    assert.deepEqual(actions, []);
    page.once("dialog", dialog => dialog.accept());
    await install.click();
    await expect(page.getByText("Waiting for the gateway to restart")).toBeVisible();
    assert.deepEqual(actions, ["os/stage", "remote/stage", "release/activate"].map(path => [path, "POST", { version }]));
    Object.assign(health, { version, process_instance: "app" });
    await expect(page.getByText("Waiting for the Pi to reboot")).toBeVisible();
    Object.assign(health, { os_version: version, process_instance: "trial" });
    Object.assign(remote, { current_version: version, os_version: version });
    Object.assign(latest, { newer: false, os_newer: false });
    state.phase = "complete";
    Object.assign(state.os, { running: "a", staged: null, state: { phase: "trying", version, to: "a" } });
    await expect(page.getByText(/Checking gateway health and remote access/)).toBeVisible();
    await expect(page.getByRole("button", { name: "Restart gateway" })).toBeDisabled();
    state.os.state.phase = "committed";
    await expect(page.getByText("App and OS are both running " + version + ".")).toBeVisible();

    state.os.state.phase = "failed";
    remote.os_version = health.os_version = "0.1.39";
    latest.os_newer = true;
    await page.reload();
    await expect(page.getByText(/did not finish installing/)).toBeVisible();
    page.once("dialog", dialog => dialog.accept());
    await page.getByRole("button", { name: "Install OS " + version }).click();
    await expect(page.getByText("Waiting for the gateway to restart")).toBeVisible();
    assert.deepEqual(actions.slice(3), ["os/stage", "os/activate"].map(path => [path, "POST", { version }]));
  } finally {
    await page.close();
  }
}
