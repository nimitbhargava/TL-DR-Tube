/* YT Summarize with Chrome AI — Side Panel + DOM transcript
   - Detects YouTube watch pages
   - Prefers transcript text already rendered in the DOM (no API key)
   - Uses requested feature check: if ('Summarizer' in self) { ... }
*/

(function () {
    const LAUNCH_ID = "ytai-launch";
    const PANEL_ID = "ytai-panel";

    // Create UI once per page
    if (document.getElementById(LAUNCH_ID)) return;

    // Launcher
    const launch = document.createElement("button");
    launch.id = LAUNCH_ID;
    launch.textContent = "Summarize";
    document.documentElement.appendChild(launch);

    // Side panel
    const panel = document.createElement("aside");
    panel.id = PANEL_ID;
    panel.innerHTML = `
    <header>
      <h3>Video summary</h3>
      <button id="ytai-close" aria-label="Close panel">✕</button>
    </header>
    <div class="meta"></div>
    <div class="status">Waiting…</div>
    <div class="body"><pre class="output"></pre></div>
  `;
    document.documentElement.appendChild(panel);

    const statusEl = panel.querySelector(".status");
    const outputEl = panel.querySelector(".output");
    const metaEl   = panel.querySelector(".meta");
    const closeBtn = panel.querySelector("#ytai-close");

    let busy = false;

    launch.addEventListener("click", () => {
        panel.classList.add("show");
        if (!busy) run();
    });

    closeBtn.addEventListener("click", () => {
        panel.classList.remove("show");
    });

    // Re-run when navigating between videos within SPA
    let lastVideo = new URL(location.href).searchParams.get("v");
    const obs = new MutationObserver(() => {
        const vid = new URL(location.href).searchParams.get("v");
        if (vid && vid !== lastVideo) {
            lastVideo = vid;
            outputEl.textContent = "";
            statusEl.classList.remove("err");
            statusEl.textContent = "Waiting…";
            metaEl.textContent = "";
            if (panel.classList.contains("show")) run();
        }
    });
    obs.observe(document.body, { childList: true, subtree: true });

    async function run() {
        busy = true;
        try {
            const videoId = new URL(location.href).searchParams.get("v");
            if (!videoId) throw new Error("No videoId found.");

            const title = getTitle();
            metaEl.textContent = title ? `“${title}”` : "";
            outputEl.textContent = "";
            statusEl.textContent = "Collecting transcript from the page…";

            // 1) Try pulling transcript already rendered in DOM
            let transcriptText = collectTranscriptFromDOM();

            // 2) If not present, try opening the transcript UI programmatically, then re-scan
            if (!transcriptText) {
                await maybeOpenTranscriptUI();
                // small wait for DOM to render
                await sleep(600);
                transcriptText = collectTranscriptFromDOM();
            }

            // 3) Fallback to metadata if still nothing
            if (!transcriptText) {
                statusEl.textContent = "No on-page transcript found. Falling back to title/description.";
                transcriptText = buildFallbackContext();
            } else {
                statusEl.textContent = `Transcript ready (${Math.round(transcriptText.length/100)/10}k chars). Summarizing…`;
            }

            // 4) Summarize using your requested support check
            const summary = await summarize(transcriptText);

            if (summary.ok) {
                statusEl.textContent = "Done.";
                outputEl.textContent = summary.text;
            } else {
                statusEl.classList.add("err");
                statusEl.textContent = summary.message;
            }
        } catch (e) {
            statusEl.classList.add("err");
            statusEl.textContent = `Error: ${e.message}`;
        } finally {
            busy = false;
        }
    }

    function getTitle() {
        return (
            document.querySelector("h1.title, h1.ytd-watch-metadata")?.innerText?.trim() ||
            document.title.replace(/ - YouTube$/, "")
        );
    }

    function buildFallbackContext() {
        const title = getTitle();
        const desc =
            document.querySelector("#description")?.innerText?.trim() ||
            document.querySelector("#description-inline-expander")?.innerText?.trim() ||
            "";
        const chapters = [...document.querySelectorAll("ytd-macro-markers-list-item-renderer a")]
            .map(a => a.textContent.trim()).filter(Boolean).join("\n");
        return `Title:\n${title}\n\nDescription:\n${desc}\n\nChapters:\n${chapters}`;
    }

    // DOM-first transcript collection
    function collectTranscriptFromDOM() {
        const lines = [];

        // Newer transcript panel entries
        const segTextNodes = document.querySelectorAll("ytd-transcript-segment-renderer #segment-text > span");
        if (segTextNodes.length) {
            segTextNodes.forEach(n => {
                const t = n.textContent.trim();
                if (t) lines.push(t);
            });
        }

        // Older transcript renderers
        const legacyRuns = document.querySelectorAll('[class*="transcript"] [class*="segment"] span, ytd-transcript-renderer span');
        if (!lines.length && legacyRuns.length) {
            legacyRuns.forEach(n => {
                const t = n.textContent.trim();
                if (t) lines.push(t);
            });
        }

        const txt = lines.join(" ");
        return txt.length ? txt : null;
    }

    // Try to open the transcript panel (best-effort; selectors can change)
    async function maybeOpenTranscriptUI() {
        // Click the “...” menu near Save/Share, then “Show transcript”
        const menuBtn =
            document.querySelector('ytd-menu-renderer yt-icon-button[aria-label*="More actions"] button') ||
            document.querySelector('ytd-menu-renderer tp-yt-paper-icon-button[aria-label*="More actions"]');

        if (menuBtn) {
            menuBtn.click();
            await sleep(150);
            const transcriptItem = [...document.querySelectorAll("ytd-menu-service-item-renderer yt-formatted-string")]
                .find(el => /transcript/i.test(el.textContent || ""));
            if (transcriptItem) transcriptItem.click();
        }
    }

    // Inject bridge.js into the page's main world
    function ensureBridgeInjected() {
        if (document.getElementById("ytai-bridge")) return;
        const s = document.createElement("script");
        s.id = "ytai-bridge";
        s.src = chrome.runtime.getURL("bridge.js");
        (document.head || document.documentElement).appendChild(s);
    }

    // Promise wrapper to talk to the page bridge
    function summarizeViaBridge(text, timeoutMs = 30000) {
        return new Promise((resolve) => {
            const reqId = Math.random().toString(36).slice(2);
            const onMsg = (event) => {
                const d = event.data;
                if (!d || d.__ytai !== true || d.type !== "YT_SUMMARIZE_RESPONSE" || d.reqId !== reqId) return;
                window.removeEventListener("message", onMsg);
                resolve({ ok: !!d.ok, text: d.text, message: d.message });
            };
            window.addEventListener("message", onMsg);

            window.postMessage({ __ytai: true, type: "YT_SUMMARIZE_REQUEST", reqId, text }, location.origin);

            setTimeout(() => {
                window.removeEventListener("message", onMsg);
                resolve({ ok: false, message: "Summarizer timed out." });
            }, timeoutMs);
        });
    }

    // Replace your previous summarize() with this:
    async function summarize(text) {
        try {
            ensureBridgeInjected();
            // Keep your preferred preflight check in the content world if you like:
            if (!("Summarizer" in self)) {
                // Content world may not expose Summarizer even when page world does.
                // We delegate to the bridge regardless; the bridge does the real check.
            }
            const result = await summarizeViaBridge(text);
            return result;
        } catch (err) {
            return { ok: false, message: `Bridge error: ${err?.message || err}` };
        }
    }


    function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }
})();
