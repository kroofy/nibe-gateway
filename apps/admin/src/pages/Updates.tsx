import { useCallback, useEffect, useState } from "react";
import type { ReactNode } from "react";
import { api, errorMessage, request } from "../api";
import type { UpdateStatus } from "../api";
import type { Health, RemoteStatus } from "../schema";
import { type PendingUpdate, clearPendingUpdate, pendingUpdate, rememberPendingUpdate } from "../lib/pendingUpdate";
import {
  ActionMessages, ActionRow, Badge, Button, CheckboxField, CodeBlock, Disclosure, FactList, Field, FieldHelp, InlineLink, Notice,
  Panel, PanelDescription, ProgressBar,
} from "../ui";
import type { BadgeTone } from "../ui";

/** What the install flow on this page is doing right now. */
type Step = "os-download" | "downloading" | "uploading" | "installing" | null;
export type Restart = { version: string; combined: boolean; oldProcess: string };

// The new app can answer /health for several minutes before the Pi reboots.
// Keep this screen outside the signed-in UI so an expired session cannot interrupt it.
export function RestartProgress({ restart }: { restart: Restart }) {
  const [appReady, setAppReady] = useState(false);
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    // A failed OS write or fallback can leave the new app running on the old
    // OS. After the probation window, return to status even in that case.
    const deadline = Date.now() + 15 * 60_000;
    const timeout = setTimeout(() => setSlow(true), 180_000);
    const timer = setInterval(() => {
      void request<Health>("/health").then(health => {
        if (!health.ready || health.process_instance === restart.oldProcess) return;
        if (!restart.combined || health.os_version === restart.version || health.version !== restart.version || Date.now() > deadline) {
          location.reload();
        } else {
          setAppReady(true);
        }
      }).catch(() => {});
    }, 2500);
    return () => { clearInterval(timer); clearTimeout(timeout); };
  }, [restart]);
  return <Panel title={"Installing " + restart.version}>
    <ProgressBar label={appReady ? "Waiting for the Pi to reboot" : "Waiting for the gateway to restart"} />
    <PanelDescription>{restart.combined && "The updater checks the new app before installing the OS. "}This can take several minutes. Sign in again after the page reloads to check the result.</PanelDescription>
    {slow && <Button variant="secondary" onClick={() => location.reload()}>Reconnect and check status</Button>}
  </Panel>;
}

export function Updates({ version, onRestart }: { version: string; onRestart: (restart: Restart) => void }) {
  const [status, setStatus] = useState<UpdateStatus | null>(null);
  const [remote, setRemote] = useState<RemoteStatus | null>(null);
  const [step, setStep] = useState<Step>(null);
  const [target, setTarget] = useState("");
  const [pending] = useState(pendingUpdate);
  const [file, setFile] = useState<File | null>(null);
  const [confirmDowngrade, setConfirmDowngrade] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const refresh = useCallback(() => api.updates().then(setStatus).catch(e => setError(errorMessage(e))), []);
  useEffect(() => { api.remoteUpdates().then(setRemote).catch(() => {}); }, []);
  // The session ends when the gateway restarts, so stop polling protected routes once installing.
  useEffect(() => {
    if (step === "installing") return;
    void refresh();
    const timer = setInterval(() => { void refresh(); }, 5000);
    return () => clearInterval(timer);
  }, [refresh, step]);
  // Follow a download (here or in another tab) once a second.
  const following = step === "os-download" || step === "downloading" || Boolean(remote?.staging);
  useEffect(() => {
    if (!following) return;
    const timer = setInterval(() => { api.remoteUpdates().then(setRemote).catch(() => {}); }, 1000);
    return () => clearInterval(timer);
  }, [following]);
  const state = status?.state;
  const available = status?.available === true;
  const latest = remote?.latest;
  const ready = state?.phase === "staged" ? state.version ?? null : null;
  const os = state?.os;
  const attempt = os?.state;
  const trial = attempt?.phase === "trying";
  const appBusy = !!state?.phase && !["idle", "complete", "rolled_back", "failed", "staged"].includes(state.phase);
  const working = trial || appBusy || busy || step !== null || Boolean(remote?.staging);
  const app = !!latest?.newer;
  // 0.1.39 can install the OS separately once the new app is running.
  const system = !!latest?.os_newer && !!os && (!app || !!os.combined);
  const combined = app && system;
  const missingBundle = !!latest && !!os?.combined && remote?.os_version !== latest.version && !latest.os_asset_size;
  const installable = latest && (app || system) && !missingBundle ? latest.version : null;
  const size = latest && (app ? latest.asset_size : 0) + (system ? latest.os_asset_size ?? 0 : 0);
  const components = combined ? "app and OS" : system ? "OS" : "app";

  async function run(operation: () => Promise<unknown>, text = "") {
    setBusy(true); setError(""); setMessage("");
    try { await operation(); setMessage(text); }
    catch (e) { setError(errorMessage(e)); }
    finally { setBusy(false); }
  }
  async function activate(next: string, includeOs = false) {
    setStep("installing");
    setTarget(next);
    const health = await request<Health>("/health");
    if (includeOs && app) await api.activateRelease(next);
    else if (includeOs) await api.activateOs(next);
    else await api.activate();
    rememberPendingUpdate(next, health.version, includeOs);
    onRestart({ version: next, combined: includeOs && app, oldProcess: health.process_instance });
  }
  function confirmInstall(next: string) {
    return window.confirm(
      `Install version ${next}?\n\nThe gateway restarts and is unavailable for about a minute; you will need to sign in again. ` +
      "If the new version does not run correctly, the current version is restored automatically.",
    );
  }
  function installOnline() {
    const next = installable;
    if (!next) return;
    const confirmed = system ? window.confirm(
      "Install " + components + " " + next + "?\n\n" +
      (combined ? "The gateway will restart and check the new app before updating the OS. " : "") +
      "The Pi will reboot. Pump communication will pause and alarm 251 may appear. Keep the Pi powered. " +
      "If the OS trial fails, the previous OS returns and the app stays installed.",
    ) : confirmInstall(next);
    if (!confirmed) return;
    void run(async () => {
      try {
        setTarget(next);
        if (system && os?.staged !== next) {
          setStep("os-download");
          await api.stageOs(next);
          setRemote(await api.remoteUpdates());
        }
        if (app && ready !== next) {
          setStep("downloading");
          const staged = await api.stageRemoteUpdate(next);
          if (staged.state?.version !== next || staged.state.phase !== "staged")
            throw new Error("The signed app does not match the selected release.");
        }
        await activate(next, system);
      } catch (e) {
        setStep(null);
        void refresh();
        api.remoteUpdates().then(setRemote).catch(() => {});
        throw e;
      }
    });
  }
  function installFile() {
    if (!file) return;
    const label = file.name.match(/(\d+\.\d+\.\d+[^\s]*?)\.tar$/)?.[1] ?? "from this file";
    if (!confirmInstall(label)) return;
    void run(async () => {
      try {
        setStep("uploading");
        const staged = await api.upload(file, confirmDowngrade);
        await activate(staged.state?.version ?? label);
      } catch (e) { setStep(null); throw e; }
    });
  }

  const summary = describe(state, available);
  return <>
    <ActionMessages error={error} message={message} />
    {pending && step === null && <Outcome pending={pending} version={version} image={remote?.os_version} state={state} />}
    <Panel title="Gateway software" action={trial ? <Badge tone="amber">Checking OS</Badge>
      : installable && !working ? <Badge tone="amber">Update available</Badge>
      : <Badge tone={summary.tone}>{summary.badge}</Badge>}>
      <FactList items={[
        ["Installed app", version],
        ...(remote?.os_version ? [["Installed OS", remote.os_version], ["Running kernel", remote.kernel ?? "Unknown"]] as [string, string][] : []),
        ["App status", summary.text],
        ...(remote?.enabled ? [["Latest release", latest
          ? <InlineLink href={latest.url} target="_blank" rel="noreferrer noopener">{latest.version}{latest.published_at ? " · " + new Date(latest.published_at).toLocaleDateString() : ""}{installable && size ? " · " + mib(size) + " MiB" : !app && !latest.os_newer && !missingBundle ? " · up to date" : ""}</InlineLink>
          : remote.error ? remoteError(remote.error) : "Not checked yet"] as [string, ReactNode]] : []),
      ]} />
      {trial && <Notice>{attempt.to === os?.running
        ? "Checking gateway health and remote access before keeping OS " + attempt.version + ". Allow several minutes."
        : "Waiting for the Pi to restart into OS " + attempt.version + "."}</Notice>}
      {attempt?.phase === "failed" && <Notice kind="error">OS {attempt.version} did not finish installing. Running OS {remote?.os_version}. Check for updates to retry.</Notice>}
      {attempt?.phase === "committed" && attempt.version === remote?.os_version && <FieldHelp>OS {attempt.version} passed its startup checks.</FieldHelp>}
      {remote?.os_version && available && !os && <LegacyOs remote={remote} />}
      {os && !os.running && <Notice kind="error">Cannot identify the running OS slot. Installation is disabled.</Notice>}
      {missingBundle && <Notice kind="error">This release is missing a compatible OS bundle. Check again when both files are available.</Notice>}
      {app && os && !os.combined && latest?.os_newer && <Notice>Install the app first. After signing in again, check for updates to install the OS. Future releases can update both together.</Notice>}
      {system && !app && ready && <Notice>Finish the staged app update before installing the OS.</Notice>}
      {system && !working && <PanelDescription>{combined ? "One install updates the gateway app and operating system." : "Only the operating system needs updating."} The Pi will reboot and briefly pause pump communication.</PanelDescription>}
      {(step === "os-download" || step === "downloading") && <FieldHelp>Keep this page open until installation starts.</FieldHelp>}
      <Progress step={step} remote={remote} target={target || installable || ""} />
      {!available && <FieldHelp>Updates are unavailable in this build. The update service is not connected.</FieldHelp>}
      <ActionRow>
        {installable && <Button disabled={!available || working || (!!os && !os.running) || (system && !app && !!ready)} onClick={installOnline}>Install {components} {installable}</Button>}
        {remote?.enabled && <Button variant="secondary" disabled={working} onClick={() => void run(async () => {
          const r = await api.checkRemoteUpdates(); setRemote(r);
          if (r.error) throw new Error(remoteError(r.error));
          return r;
        }, "")}>Check for updates</Button>}
      </ActionRow>
      {remote && !remote.enabled && <FieldHelp>Online updates are turned off on this gateway (<code>--update-repository none</code>); install from a file instead.</FieldHelp>}
      <Disclosure summary="Install from a file">
        <PanelDescription>Updates the app only. Choose a signed release file (<code>nibe-gateway-x.y.z.tar</code>) you downloaded yourself.</PanelDescription>
        <Field label="Release file (.tar)"><input type="file" accept=".tar" disabled={!available || working} onChange={e => setFile(e.target.files?.[0] || null)} /></Field>
        <CheckboxField label="Allow installing an older version" checked={confirmDowngrade} disabled={!available || working} onChange={setConfirmDowngrade} />
        <ActionRow><Button variant="secondary" disabled={!available || working || !file} onClick={installFile}>Install from file</Button></ActionRow>
      </Disclosure>
      <Disclosure summary="Technical details">
        <FactList items={[
          ["Updater phase", state?.phase ?? "Unknown"],
          ["Last outcome", state?.outcome ?? "None"],
          ["Active app slot", state?.active ?? "Unknown"],
          ["Active OS slot", os?.running ?? "Unknown"],
          ["Verified OS download", os?.staged ?? "None"],
          ["Release source", remote?.repository ?? "Off"],
          ["Last checked", remote?.checked_at_ms ? new Date(remote.checked_at_ms).toLocaleString() : "Never"],
        ]} />
        {ready && <Button variant="secondary" disabled={working} onClick={() => {
          if (confirmInstall(ready)) void run(() => activate(ready).catch(e => { setStep(null); throw e; }));
        }}>Install staged app only ({ready})</Button>}
        <ActionRow><Button variant="secondary" disabled={working} onClick={() => void refresh()}>Refresh</Button></ActionRow>
      </Disclosure>
    </Panel>
    <Panel title="Restart & recovery">
      <PanelDescription>Restarting ends your session. Restoring the previous app keeps your settings and the current OS. Network recovery opens the open setup network, where an admin password is still required, and may disconnect this browser.</PanelDescription>
      <ActionRow>
        <Button variant="secondary" disabled={!available || working} onClick={() => { if (window.confirm("Restart the gateway now?")) void run(api.restart, "Restart accepted. Sign in again after startup."); }}>Restart gateway</Button>
        <Button variant="secondary" disabled={!available || working || !state?.previous || state?.phase !== "complete"} onClick={() => { if (window.confirm("Restore the previous gateway application? The OS will stay the same.")) void run(api.rollback, "Restore accepted. Sign in again when the gateway is back."); }}>Restore previous app</Button>
        <Button variant="secondary" disabled={working} onClick={() => { if (window.confirm("Start network recovery? This may disconnect your browser.")) void run(api.recovery, "Network recovery started. Reconnect to the setup network if disconnected."); }}>Start recovery</Button>
      </ActionRow>
    </Panel>
  </>;
}

function LegacyOs({ remote }: { remote: RemoteStatus }) {
  const release = remote.latest;
  // Never interpolate a browser host, URL or unvalidated release text into a shell command.
  const version = release?.os_asset_size && /^\d+\.\d+\.\d+$/.test(release.version) ? release.version : "";
  const [major, minor, patch] = version.split(".").map(Number);
  const supported = major > 0 || minor > 1 || (minor === 1 && patch >= 39);
  // Early Alpine trials used calendar versions before the first public OS bundle.
  const legacyDate = /^2026\.\d+\.\d+-alpine\./.test(remote.os_version ?? "");
  const file = supported && (release?.os_newer || legacyDate) ? "nibe-os-alpine-" + version + ".tar" : null;
  return <>
    <Notice>This OS needs a one-time update over SSH to enable OS installs from this page. You can keep the current SD card and settings.</Notice>
    <Disclosure summary="How to enable OS updates">
      <PanelDescription>Finish the application update first. Add your public SSH key under <InlineLink href="#access">Access</InlineLink>. Use a signed OS bundle from 0.1.39 or later that is newer than your installed OS.</PanelDescription>
      {file && release && <PanelDescription>Download <code>{file}</code> from the <InlineLink href={release.url} target="_blank" rel="noreferrer noopener">release page</InlineLink>.</PanelDescription>}
      <PanelDescription>In the download folder on your computer, run this in a Unix shell. Adjust the filename and host if needed. The Pi verifies the bundle and reboots. Pump communication will pause and alarm 251 may appear.</PanelDescription>
      <CodeBlock>{"ssh -T nibe-admin@nibe-gateway.local 'cat | sudo -n /usr/lib/nibe-gateway/nibe-updater os-install /dev/stdin' < " + (file ?? "nibe-os-alpine-VERSION.tar")}</CodeBlock>
      <FieldHelp>After the restart, sign in and check the installed OS and trial result here.</FieldHelp>
    </Disclosure>
  </>;
}

function Progress({ step, remote, target }: { step: Step; remote: RemoteStatus | null; target: string }) {
  const download = step === "installing" ? null : remote?.staging;
  const name = (download?.os || step === "os-download" ? "OS " : "app ") + target;
  if (download?.phase === "downloading")
    return <ProgressBar label={`Downloading ${name}`} value={download.received_bytes} max={download.total_bytes} detail={`${mib(download.received_bytes)} of ${mib(download.total_bytes)} MiB`} />;
  if (download?.phase === "verifying") return <ProgressBar label="Checking the signature" />;
  switch (step) {
    case "os-download":
    case "downloading": return <ProgressBar label={`Downloading ${name}`} />;
    case "uploading": return <ProgressBar label="Uploading and checking the file" />;
    case "installing": return <ProgressBar label={`Installing ${target}`} />;
    default: return null;
  }
}

/** Result of an update this tab started, shown after the restart and the new sign-in. */
function Outcome({ pending, version, image, state }: { pending: PendingUpdate; version: string; image?: string | null; state: UpdateStatus["state"] | undefined }) {
  const phase = state?.phase;
  const os = state?.os?.state;
  const appDone = phase === "complete" || phase === "rolled_back" || phase === "failed";
  const finished = pending.os
    ? !!image && version !== "Unavailable" && os?.phase !== "trying" && (appDone || phase === "idle")
    : appDone;
  useEffect(() => { if (finished) clearPendingUpdate(); }, [finished]);
  if (!state) return null;
  if (pending.os) {
    if (!finished || os?.phase === "failed") return null;
    if (os?.phase === "committed" && os.version === pending.version && image === pending.version && version === pending.version)
      return <Notice>App and OS are both running {pending.version}.</Notice>;
    if (image === pending.version && pending.from === version)
      return <Notice>Installed OS {image}. The app remains at {version}.</Notice>;
    return <Notice kind="warning">The update to {pending.version} is incomplete. Check the installed versions and retry the remaining update.</Notice>;
  }
  if (phase === "rolled_back" || phase === "failed" || (finished && version !== "Unavailable" && version !== pending.version))
    return <Notice kind="error">The update to {pending.version} did not start correctly, so version {version} was restored. Your settings are unchanged.</Notice>;
  if (phase === "complete") return <Notice>Updated from {pending.from} to {pending.version}.</Notice>;
  return <Notice>Updated to {pending.version}. The gateway is checking that it runs correctly; this takes up to 10 minutes, and the previous version is restored automatically if not.</Notice>;
}

function describe(state: UpdateStatus["state"] | undefined, available: boolean): { badge: string; tone: BadgeTone; text: string } {
  if (!available) return { badge: "Unavailable", tone: "neutral", text: "Update service unavailable" };
  switch (state?.phase) {
    case "staged": return { badge: "Ready to install", tone: "amber", text: `Version ${state.version} is downloaded and ready to install` };
    case "staging": return { badge: "Downloading", tone: "neutral", text: "Checking a new version" };
    case "switching": case "checking": return { badge: "Installing", tone: "neutral", text: "Installing" };
    case "probation": return { badge: "Checking", tone: "neutral", text: "Checking that the new version runs correctly (up to 10 minutes)" };
    case "rolling_back": return { badge: "Restoring", tone: "amber", text: "Restoring the previous version" };
    case "rolled_back": return { badge: "Restored", tone: "amber", text: "The last update did not start correctly; the previous version was restored" };
    case "failed": return { badge: "Needs attention", tone: "amber", text: "The last update failed; see Technical details" };
    case "complete": return { badge: "Installed", tone: "green", text: "Running normally" };
    default: return { badge: "Installed", tone: "green", text: "Running normally" };
  }
}

function mib(bytes: number): string {
  return (bytes / 1048576).toFixed(1);
}

function remoteError(code?: string | null): string {
  switch (code) {
    case "unreachable": return "The release server could not be reached";
    case "no_release": return "No published release";
    case "no_asset": return "The latest release has no signed gateway file";
    case "invalid_release": return "The latest release is malformed";
    case null: case undefined: return "Not checked yet";
    default: return "Unknown error";
  }
}
