"use client";

import { FormEvent, KeyboardEvent, useEffect, useMemo, useRef, useState } from "react";

type View = "browser" | "terminal" | "library" | "settings";
type Entry = { id: number; command: string; output: string; code: number | null };
type Visit = { url: string; at: number };

declare global {
  interface Window {
    $scramjetController?: any;
    $scramjetUtils?: any;
    LibcurlTransport?: { LibcurlClient?: new (options: { websocket: string }) => any };
  }
}

const scriptPromises = new Map<string, Promise<void>>();
const DEFAULT_SHORTCUTS = [
  { name: "DuckDuckGo", url: "https://duckduckgo.com/", mark: "DDG", note: "Search privately" },
  { name: "Wikipedia", url: "https://www.wikipedia.org/", mark: "W", note: "The free encyclopedia" },
  { name: "Internet Archive", url: "https://web.archive.org/", mark: "IA", note: "A library of the web" },
  { name: "GitHub", url: "https://github.com/", mark: "GH", note: "Code and projects" },
  { name: "Reddit", url: "https://www.reddit.com/", mark: "r/", note: "Communities" },
  { name: "Example", url: "https://example.com/", mark: "EX", note: "Connection test" }
];

function loadScript(src: string): Promise<void> {
  const existing = scriptPromises.get(src);
  if (existing) return existing;
  const promise = new Promise<void>((resolve, reject) => {
    const script = document.createElement("script");
    script.src = src;
    script.async = true;
    script.dataset.proxyRuntime = src;
    script.onload = () => resolve();
    script.onerror = () => reject(new Error("Could not load proxy runtime file: " + src));
    document.head.appendChild(script);
  });
  scriptPromises.set(src, promise);
  promise.catch(() => scriptPromises.delete(src));
  return promise;
}

function normalizeAddress(raw: string): string {
  const value = raw.trim();
  if (!value) throw new Error("Enter a web address or search term.");
  if (/\s/.test(value) && !/^https?:\/\//i.test(value)) {
    return "https://duckduckgo.com/?q=" + encodeURIComponent(value);
  }
  const candidate = /^[a-z][a-z0-9+.-]*:\/\//i.test(value) ? value : "https://" + value;
  const url = new URL(candidate);
  if (!["http:", "https:"].includes(url.protocol)) throw new Error("Only HTTP and HTTPS addresses are supported.");
  if (url.username || url.password) throw new Error("Addresses containing usernames or passwords are not allowed.");
  return url.toString();
}

function shortHost(value: string): string {
  try { return new URL(value).hostname.replace(/^www\./, ""); } catch { return "new tab"; }
}

export default function Home() {
  const [view, setView] = useState<View>("browser");
  const [address, setAddress] = useState("");
  const [activeUrl, setActiveUrl] = useState("");
  const [browserStatus, setBrowserStatus] = useState("IDLE");
  const [browserError, setBrowserError] = useState("");
  const [visits, setVisits] = useState<Visit[]>([]);
  const [bookmarks, setBookmarks] = useState<string[]>([]);
  const [command, setCommand] = useState("");
  const [entries, setEntries] = useState<Entry[]>([]);
  const [busy, setBusy] = useState(false);
  const [terminalStatus, setTerminalStatus] = useState("ON DEMAND");
  const [cwd, setCwd] = useState("/vercel/sandbox");
  const [fileName, setFileName] = useState("");
  const [fileStatus, setFileStatus] = useState("");
  const [settingsMessage, setSettingsMessage] = useState("");
  const input = useRef<HTMLTextAreaElement>(null);
  const output = useRef<HTMLDivElement>(null);
  const browserFrame = useRef<HTMLIFrameElement>(null);
  const frameRef = useRef<any>(null);
  const controllerRef = useRef<any>(null);
  const startPromise = useRef<Promise<any> | null>(null);
  const commandHistory = useRef<string[]>([]);
  const commandIndex = useRef(-1);
  const visitedLoaded = useRef(false);

  const terminalPath = useMemo(() => {
    if (cwd === "/vercel/sandbox") return "~/workspace";
    return cwd.startsWith("/vercel/sandbox/") ? "~/workspace/" + cwd.slice("/vercel/sandbox/".length) : cwd;
  }, [cwd]);

  useEffect(() => {
    try {
      const storedVisits = JSON.parse(localStorage.getItem("linuxtermial-visits") || "[]");
      if (Array.isArray(storedVisits)) setVisits(storedVisits.filter((v) => v && typeof v.url === "string").slice(0, 80));
      const storedBookmarks = JSON.parse(localStorage.getItem("linuxtermial-bookmarks") || "[]");
      if (Array.isArray(storedBookmarks)) setBookmarks(storedBookmarks.filter((v) => typeof v === "string").slice(0, 80));
    } catch {
      localStorage.removeItem("linuxtermial-visits");
      localStorage.removeItem("linuxtermial-bookmarks");
    }
    visitedLoaded.current = true;
  }, []);

  useEffect(() => {
    if (visitedLoaded.current) localStorage.setItem("linuxtermial-visits", JSON.stringify(visits.slice(0, 80)));
  }, [visits]);

  useEffect(() => {
    if (visitedLoaded.current) localStorage.setItem("linuxtermial-bookmarks", JSON.stringify(bookmarks.slice(0, 80)));
  }, [bookmarks]);

  useEffect(() => {
    output.current?.scrollTo({ top: output.current.scrollHeight, behavior: "smooth" });
  }, [entries]);

  function rememberVisit(url: string) {
    setVisits((old) => {
      if (old[0]?.url === url) return old;
      return [{ url, at: Date.now() }, ...old].slice(0, 80);
    });
  }

  async function startBrowser() {
    if (frameRef.current && controllerRef.current) return frameRef.current;
    if (startPromise.current) return startPromise.current;

    setBrowserStatus("CONNECTING");
    setBrowserError("");
    startPromise.current = (async () => {
      const ticketResponse = await fetch("/api/proxy-ticket", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
        cache: "no-store"
      });
      const ticket = await ticketResponse.json();
      if (!ticketResponse.ok || typeof ticket.wispUrl !== "string") {
        throw new Error(ticket.error || "Could not obtain a private proxy connection ticket.");
      }

      const registration = await navigator.serviceWorker.register("/sw.js", {
        scope: "/",
        updateViaCache: "none"
      });
      await navigator.serviceWorker.ready;

      if (!navigator.serviceWorker.controller) {
        await new Promise<void>((resolve, reject) => {
          const timer = window.setTimeout(() => reject(new Error("The browser proxy worker did not take control. Reload this page and try again.")), 12000);
          navigator.serviceWorker.addEventListener("controllerchange", () => {
            window.clearTimeout(timer);
            resolve();
          }, { once: true });
        });
      }

      for (const src of [
        "/scram/scramjet.js",
        "/controller/controller.api.js",
        "/utils/scramjet-utils.js",
        "/libcurl/index.js"
      ]) {
        await loadScript(src);
      }

      const Controller = window.$scramjetController?.Controller;
      const LibcurlClient = window.LibcurlTransport?.LibcurlClient;
      if (!Controller || !LibcurlClient) {
        throw new Error("The Scramjet runtime loaded, but its controller or transport class was not found.");
      }

      const serviceworker = navigator.serviceWorker.controller ?? registration.active;
      if (!serviceworker) throw new Error("The proxy service worker is not active.");

      const controller = new Controller({
        serviceworker,
        transport: new LibcurlClient({ websocket: ticket.wispUrl }),
        config: {
          scramjetPath: "/scram/scramjet.js",
          wasmPath: "/scram/scramjet.wasm",
          injectPath: "/controller/controller.inject.js"
        }
      });
      await controller.wait();

      const Utils = window.$scramjetUtils;
      const plugins: any[] = [];
      if (Utils?.UrlWatcherPlugin) {
        plugins.push(new Utils.UrlWatcherPlugin((next: unknown) => {
          const url = next instanceof URL ? next.toString() : String(next);
          setActiveUrl(url);
          setAddress(url);
          rememberVisit(url);
        }));
      }

      const element = browserFrame.current;
      if (!element) throw new Error("The browser view is not ready.");
      const frame = controller.createFrame(element, { plugins });
      controllerRef.current = controller;
      frameRef.current = frame;

      // Keeps the service worker's in-memory routing table alive while the tab is open.
      window.setInterval(() => navigator.serviceWorker.controller?.postMessage("keepalive"), 15000);
      setBrowserStatus("READY");
      return frame;
    })();

    try {
      return await startPromise.current;
    } catch (error) {
      startPromise.current = null;
      setBrowserStatus("ERROR");
      throw error;
    }
  }

  async function navigate(raw: string) {
    let target = "";
    try {
      target = normalizeAddress(raw);
      setAddress(target);
      setBrowserError("");
      setBrowserStatus("LOADING");
      const frame = await startBrowser();
      await frame.go(target);
      setActiveUrl(target);
      rememberVisit(target);
      setBrowserStatus("READY");
      setView("browser");
    } catch (error) {
      setBrowserStatus("ERROR");
      setBrowserError(error instanceof Error ? error.message : "The page could not be opened.");
    }
  }

  function submitAddress(event: FormEvent) {
    event.preventDefault();
    void navigate(address);
  }

  function bookmarkCurrent() {
    if (!activeUrl) return;
    setBookmarks((old) => old.includes(activeUrl) ? old.filter((item) => item !== activeUrl) : [activeUrl, ...old].slice(0, 80));
  }

  function goHome() {
    setActiveUrl("");
    setAddress("");
    setBrowserError("");
    setBrowserStatus(frameRef.current ? "READY" : "IDLE");
  }

  async function run(raw: string) {
    const value = raw.trim();
    if (!value || busy) return;
    if (value === "clear" || value === "clear-screen") {
      setEntries([]);
      setCommand("");
      return;
    }
    if (value === "help") {
      setEntries((old) => [...old, {
        id: Date.now(),
        command: value,
        code: 0,
        output: [
          "GNU Bash command execution inside your private Vercel Sandbox.",
          "Shell operators, pipes, redirects, variables, loops, scripts, curl, wget, Python, Node, Git and package managers are available.",
          "The sandbox filesystem and installed packages persist between requests. Your current directory is remembered.",
          "Each command gets a fresh non-interactive Bash process with a 45-second limit.",
          "",
          "Examples:",
          "  ls -la",
          "  mkdir -p projects && cd projects",
          "  printf 'hello\\n' | tee hello.txt",
          "  python3 -c 'print(6 * 7)'",
          "  curl -I https://example.com",
          "",
          "Interactive TTY programs such as vim/top are not supported in this command interface."
        ].join("\n")
      }]);
      setCommand("");
      return;
    }

    commandHistory.current = [...commandHistory.current.filter((item) => item !== value), value].slice(-100);
    commandIndex.current = -1;
    setBusy(true);
    setCommand("");
    setTerminalStatus("RUNNING");
    const id = Date.now();
    setEntries((old) => [...old, { id, command: value, output: "Running in your isolated Linux microVM…", code: null }]);

    try {
      const response = await fetch("/api/terminal", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ command: value })
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Sandbox request failed.");
      setCwd(typeof data.cwd === "string" ? data.cwd : cwd);
      setTerminalStatus("ACTIVE");
      setEntries((old) => old.map((entry) => entry.id === id ? {
        ...entry,
        output: data.output || "(no output)",
        code: typeof data.exitCode === "number" ? data.exitCode : 0
      } : entry));
    } catch (error) {
      setTerminalStatus("ERROR");
      setEntries((old) => old.map((entry) => entry.id === id ? {
        ...entry,
        output: error instanceof Error ? error.message : "Sandbox unavailable.",
        code: 1
      } : entry));
    } finally {
      setBusy(false);
      input.current?.focus();
    }
  }

  async function uploadFile(file?: File) {
    if (!file) return;
    setFileStatus("Uploading " + file.name + "…");
    const form = new FormData();
    form.append("file", file);
    try {
      const response = await fetch("/api/files", { method: "POST", body: form });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Upload failed.");
      setFileName(file.name);
      setFileStatus("Uploaded " + file.name + " (" + data.size + " bytes)");
    } catch (error) {
      setFileStatus(error instanceof Error ? error.message : "Upload failed.");
    }
  }

  async function downloadFile() {
    const name = fileName.trim();
    if (!name) return;
    setFileStatus("Preparing " + name + "…");
    try {
      const response = await fetch("/api/files?name=" + encodeURIComponent(name));
      if (!response.ok) {
        const data = await response.json();
        throw new Error(data.error || "Download failed.");
      }
      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = name;
      anchor.click();
      URL.revokeObjectURL(url);
      setFileStatus("Downloaded " + name);
    } catch (error) {
      setFileStatus(error instanceof Error ? error.message : "Download failed.");
    }
  }

  function handleCommandKey(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      void run(command);
    }
    if (event.key === "ArrowUp" && !command.includes("\n") && commandHistory.current.length) {
      event.preventDefault();
      const next = commandIndex.current < 0 ? commandHistory.current.length - 1 : Math.max(0, commandIndex.current - 1);
      commandIndex.current = next;
      setCommand(commandHistory.current[next] || "");
    }
    if (event.key === "ArrowDown" && commandIndex.current >= 0) {
      event.preventDefault();
      const next = commandIndex.current + 1;
      if (next >= commandHistory.current.length) {
        commandIndex.current = -1;
        setCommand("");
      } else {
        commandIndex.current = next;
        setCommand(commandHistory.current[next] || "");
      }
    }
    if (event.key.toLowerCase() === "l" && event.ctrlKey) {
      event.preventDefault();
      setEntries([]);
    }
  }

  function clearVisits() {
    setVisits([]);
    localStorage.removeItem("linuxtermial-visits");
    setSettingsMessage("Local browsing history cleared.");
  }

  function clearBookmarks() {
    setBookmarks([]);
    localStorage.removeItem("linuxtermial-bookmarks");
    setSettingsMessage("Bookmarks cleared from this browser.");
  }

  const isBookmarked = activeUrl ? bookmarks.includes(activeUrl) : false;

  return (
    <main className="retro-shell">
      <header className="masthead">
        <a className="wordmark" href="/" onClick={(event) => { event.preventDefault(); goHome(); setView("browser"); }}>
          <span className="brand-mark">LT<span>_</span></span>
          <span className="brand-name">LINUXTERMIAL<small>GHOSTNET INTERNET SUITE</small></span>
        </a>
        <div className="masthead-right">
          <span className="online-lamp"><i /> PRIVATE SESSION</span>
          <span className="build-tag">EST. 2001&nbsp; / &nbsp;BUILD 02.6</span>
        </div>
      </header>

      <div className="browser-menubar">
        <span>FILE</span><span>EDIT</span><span>VIEW</span><span>TOOLS</span><span>HELP</span>
        <div className="menu-right">WELCOME BACK, NET CITIZEN</div>
      </div>

      <div className="desktop-grid">
        <aside className="desktop-sidebar">
          <div className="sidebar-cap">CONTROL PANEL</div>
          <button className={view === "browser" ? "side-link selected" : "side-link"} onClick={() => setView("browser")}><span>▣</span> WEB BROWSER <kbd>01</kbd></button>
          <button className={view === "terminal" ? "side-link selected" : "side-link"} onClick={() => setView("terminal")}><span>⌘</span> BASH TERMINAL <kbd>02</kbd></button>
          <button className={view === "library" ? "side-link selected" : "side-link"} onClick={() => setView("library")}><span>▤</span> BOOKMARKS <kbd>{bookmarks.length.toString().padStart(2,"0")}</kbd></button>
          <button className={view === "settings" ? "side-link selected" : "side-link"} onClick={() => setView("settings")}><span>⚙</span> PRIVACY CENTER <kbd>04</kbd></button>

          <div className="side-divider" />
          <div className="sidebar-cap">NETWORK STATUS</div>
          <div className="side-status"><span className={browserStatus === "READY" ? "status-dot green" : "status-dot"} /> PROXY ENGINE <b>{browserStatus}</b></div>
          <div className="side-status"><span className={terminalStatus === "ACTIVE" ? "status-dot green" : "status-dot"} /> LINUX VM <b>{terminalStatus}</b></div>
          <div className="side-note">Your browsing history and bookmarks stay in this browser&apos;s local storage.</div>

          <div className="sidebar-bottom">
            <div className="pixel-globe">◎</div>
            <b>THE OLD WEB IS STILL HERE.</b>
            <p>Explore thoughtfully. Leave fewer traces.</p>
            <span>MODEM READY · 56K*</span>
          </div>
        </aside>

        <section className="workspace">
          <div className="workspace-title">
            <div>
              <div className="eyebrow">WELCOME TO THE INFORMATION SUPERHIGHWAY</div>
              <h1>{view === "browser" ? <>GHOSTNET <em>BROWSER</em></> : view === "terminal" ? <>BASH <em>WORKSTATION</em></> : view === "library" ? <>YOUR <em>BOOKMARKS</em></> : <>PRIVACY <em>CENTER</em></>}</h1>
              <p>{view === "browser" ? "A private window into the wider web. No trackers or analytics added by this app." : view === "terminal" ? "A real Linux shell running in an isolated, per-session microVM." : view === "library" ? "Your saved locations, kept on this device." : "Know what this service can — and cannot — keep private."}</p>
            </div>
            <div className="retro-stamp"><span>INTERNET</span><b>EXPLORER</b><small>NOT THE MICROSOFT ONE</small></div>
          </div>

          <section className={view === "browser" ? "view-panel visible" : "view-panel"}>
            <div className="window-frame browser-window">
              <div className="window-titlebar"><span className="window-icon">🌐</span><b>GHOSTNET NAVIGATOR 2.6</b><span className="window-actions">_ &nbsp; □ &nbsp; ×</span></div>
              <div className="browser-tools">
                <button title="Back" onClick={() => browserFrame.current?.contentWindow?.history.back()}>◀</button>
                <button title="Forward" onClick={() => browserFrame.current?.contentWindow?.history.forward()}>▶</button>
                <button title="Reload" onClick={() => activeUrl && void navigate(activeUrl)}>⟳</button>
                <button title="Home" onClick={goHome}>⌂</button>
                <form className="address-form" onSubmit={submitAddress}>
                  <span className="address-lock">◈</span>
                  <input value={address} onChange={(event) => setAddress(event.target.value)} placeholder="Type a URL or search the web..." spellCheck={false} autoCapitalize="off" />
                  <button type="submit">GO!</button>
                </form>
                <button className={isBookmarked ? "tool-star saved" : "tool-star"} title="Bookmark this page" onClick={bookmarkCurrent}>{isBookmarked ? "★" : "☆"}</button>
              </div>
              <div className="browser-statusline">
                <span><i className={browserStatus === "READY" ? "status-dot green" : "status-dot"} /> {browserStatus === "READY" ? "PROXY CONNECTED" : browserStatus === "LOADING" ? "LOADING DESTINATION…" : browserStatus === "CONNECTING" ? "CONNECTING TO PRIVATE RELAY…" : browserStatus}</span>
                <span>{activeUrl ? shortHost(activeUrl) : "NEW TAB"} · TLS RELAY</span>
              </div>
              <div className="browser-viewport">
                {!activeUrl && (
                  <div className="start-page">
                    <div className="start-sky"><span className="sunburst">✳</span><div className="start-copy"><small>YOU HAVE ARRIVED AT</small><h2>THE WORLD<br/><em>WIDE WEB</em></h2><p>There&apos;s a whole internet out there.</p></div><div className="pixel-cloud cloud-one" /><div className="pixel-cloud cloud-two" /></div>
                    <div className="shortcut-heading"><b>QUICK LINKS</b><span>SELECT A DESTINATION TO CONNECT</span></div>
                    <div className="shortcut-grid">
                      {DEFAULT_SHORTCUTS.map((item) => (
                        <button className="shortcut" key={item.name} onClick={() => void navigate(item.url)}>
                          <span className="shortcut-mark">{item.mark}</span><span><b>{item.name}</b><small>{item.note}</small></span><i>↗</i>
                        </button>
                      ))}
                    </div>
                    <div className="start-footnote">TIP: TYPE A WEBSITE OR A SEARCH INTO THE ADDRESS BAR ABOVE.</div>
                  </div>
                )}
                <iframe ref={browserFrame} className="proxy-frame" title="GhostNet proxied website" style={{ display: activeUrl ? "block" : "none" }} onLoad={() => { if (activeUrl) setBrowserStatus("READY"); }} />
              </div>
              {browserError && <div className="browser-error">⚠ {browserError}</div>}
            </div>
            <div className="browser-foot"><span>◈ END-TO-END ENCRYPTED TRANSPORT</span><span>YOUR DESTINATION MAY STILL SEE THE RELAY IP</span></div>
          </section>

          <section className={view === "terminal" ? "view-panel visible" : "view-panel"}>
            <div className="terminal-layout">
              <div className="window-frame terminal-window">
                <div className="window-titlebar terminal-titlebar"><span className="window-icon">⌘</span><b>GNU BASH — ubuntu@ghostnet</b><span className="window-actions">_ &nbsp; □ &nbsp; ×</span></div>
                <div className="terminal-toolbar"><span><i className="status-dot green" /> ISOLATED LINUX MICROVM</span><span>SESSION: PRIVATE</span><button onClick={() => setEntries([])}>CLEAR SCREEN</button></div>
                <div className="terminal-output" ref={output} onClick={() => input.current?.focus()}>
                  {entries.length === 0 && <div className="terminal-welcome">
                    <pre>{String.raw`  _     ___ _   _ _   ___ _____ ____  __  __ ___    _    _
 | |   |_ _| \ | | | / /_ _|_   _|  \/  |_ _|  / \  | |
 | |    | ||  \| | |/ / | |  | | | |\/| || |  / _ \ | |
 | |___ | || |\  |   <  | |  | | | |  | || | / ___ \| |___
 |_____|___|_| \_|_|\_\___| |_| |_|  |_|___/_/   \_\_____|`}</pre>
                    <p>Welcome to GNU Bash on GhostNet.</p>
                    <p>Commands run inside your own persistent Vercel Sandbox microVM.</p>
                    <p>Type <code>help</code> for examples. Shift+Enter inserts a new line.</p>
                  </div>}
                  {entries.map((entry) => <div className="command-entry" key={entry.id}>
                    <div className="command-line"><b>ubuntu@ghostnet</b><span>:{terminalPath}$</span> {entry.command}</div>
                    <pre className={entry.code === 1 ? "command-error" : ""}>{entry.output}</pre>
                    {entry.code !== null && <small>EXIT {entry.code}</small>}
                  </div>)}
                  {busy && <div className="terminal-running">● EXECUTING BASH COMMAND…</div>}
                </div>
                <form className="bash-inputbar" onSubmit={(event) => { event.preventDefault(); void run(command); }}>
                  <strong>❯</strong>
                  <textarea ref={input} value={command} onChange={(event) => setCommand(event.target.value)} onKeyDown={handleCommandKey} placeholder="Enter Bash command… (Shift+Enter for multiline)" rows={1} disabled={busy} autoComplete="off" spellCheck={false} />
                  <button type="submit" disabled={busy || !command.trim()}>RUN ↵</button>
                </form>
              </div>
              <aside className="terminal-side">
                <div className="mini-panel"><div className="mini-panel-title">MACHINE INFO</div><b>Ubuntu Linux</b><small>Isolated microVM</small><div className="mini-row"><span>Shell</span><b>GNU Bash</b></div><div className="mini-row"><span>CPU</span><b>1 vCPU</b></div><div className="mini-row"><span>Network</span><b>Outbound ON</b></div><div className="mini-row"><span>Directory</span><b>{terminalPath}</b></div></div>
                <div className="mini-panel"><div className="mini-panel-title">QUICK COMMANDS</div>
                  {["whoami","pwd","uname -a","ls -la","python3 --version","git --version","df -h"].map((item) => <button className="quick-command" key={item} disabled={busy} onClick={() => void run(item)}>{item}<span>↵</span></button>)}
                </div>
              </aside>
            </div>
            <div className="file-panel">
              <div className="file-panel-heading"><b>▤ FILE TRANSFER</b><small>Upload a file into /vercel/sandbox or download one by filename · 4 MB max</small></div>
              <label className="retro-button">UPLOAD FILE<input type="file" onChange={(event) => void uploadFile(event.target.files?.[0])} /></label>
              <input className="retro-text" value={fileName} onChange={(event) => setFileName(event.target.value)} placeholder="filename.ext" />
              <button className="retro-button" onClick={() => void downloadFile()} disabled={!fileName.trim()}>DOWNLOAD ↧</button>
              {fileStatus && <small className="file-status">{fileStatus}</small>}
            </div>
            <div className="terminal-disclaimer">NOTE: This is full Bash command execution, but each command starts a fresh non-interactive shell. Files, installed packages, and your working directory persist. Interactive TTY programs are not available.</div>
          </section>

          <section className={view === "library" ? "view-panel visible" : "view-panel"}>
            <div className="library-panels">
              <div className="window-frame library-window"><div className="window-titlebar"><span className="window-icon">★</span><b>SAVED BOOKMARKS</b><span className="window-actions">_ &nbsp; □ &nbsp; ×</span></div>
                <div className="library-list">
                  {bookmarks.length === 0 ? <div className="empty-library">No bookmarks yet.<br/>Use the ☆ button in the browser to save a page.</div> : bookmarks.map((item) => <div className="library-item" key={item}><button onClick={() => void navigate(item)}><b>{shortHost(item)}</b><small>{item}</small></button><button className="remove-bookmark" title="Remove bookmark" onClick={() => setBookmarks((old) => old.filter((url) => url !== item))}>×</button></div>)}
                </div>
              </div>
              <div className="window-frame library-window"><div className="window-titlebar"><span className="window-icon">◷</span><b>LOCAL HISTORY</b><span className="window-actions">_ &nbsp; □ &nbsp; ×</span></div>
                <div className="library-list">
                  {visits.length === 0 ? <div className="empty-library">No local browsing history.</div> : visits.map((item) => <button className="history-item" key={item.url + item.at} onClick={() => void navigate(item.url)}><b>{shortHost(item.url)}</b><small>{item.url}</small></button>)}
                </div>
              </div>
            </div>
            <div className="privacy-inline"><b>LOCAL ONLY:</b> bookmarks and history are stored in this browser&apos;s local storage. They are not synced to the proxy server. Anyone using this same browser profile may still be able to see them.</div>
          </section>

          <section className={view === "settings" ? "view-panel visible" : "view-panel"}>
            <div className="settings-grid">
              <div className="window-frame"><div className="window-titlebar"><span className="window-icon">◈</span><b>PRIVACY CHECKUP</b><span className="window-actions">_ &nbsp; □ &nbsp; ×</span></div>
                <div className="settings-body">
                  <div className="privacy-row"><span className="privacy-icon">✓</span><div><b>No app analytics</b><small>This app does not add an analytics or advertising tracker.</small></div><strong>ON</strong></div>
                  <div className="privacy-row"><span className="privacy-icon">✓</span><div><b>Local browsing history</b><small>Stored only in this browser profile. Clear it whenever you like.</small></div><strong>LOCAL</strong></div>
                  <div className="privacy-row"><span className="privacy-icon">✓</span><div><b>Signed relay access</b><small>Short-lived tickets protect the separate WebSocket proxy service.</small></div><strong>ON</strong></div>
                  <div className="privacy-row"><span className="privacy-icon">!</span><div><b>Not anonymous browsing</b><small>The relay operator and destination websites can still observe connection metadata. This is not Tor or a no-logs anonymity service.</small></div><strong>READ</strong></div>
                </div>
              </div>
              <div className="window-frame"><div className="window-titlebar"><span className="window-icon">⚙</span><b>LOCAL DATA CONTROLS</b><span className="window-actions">_ &nbsp; □ &nbsp; ×</span></div>
                <div className="settings-body data-actions">
                  <p>Remove locally saved browsing data from this browser profile.</p>
                  <button className="retro-button" onClick={clearVisits}>CLEAR BROWSING HISTORY</button>
                  <button className="retro-button" onClick={clearBookmarks}>CLEAR ALL BOOKMARKS</button>
                  {settingsMessage && <small className="file-status">{settingsMessage}</small>}
                </div>
              </div>
            </div>
            <div className="privacy-inline"><b>IMPORTANT:</b> HTTPS encrypts traffic between your browser transport and the destination, but the relay still routes connections and destination sites see the relay&apos;s IP address. Do not use this service as a substitute for a trusted VPN, Tor, or sensitive-account security.</div>
          </section>

          <footer className="workspace-footer"><span>LINUXTERMIAL © 2001—2026</span><span>MADE FOR THE CURIOUS · POWERED BY VERCEL + RAILWAY</span><span>56,000 BPS IN SPIRIT</span></footer>
        </section>
      </div>
    </main>
  );
}
