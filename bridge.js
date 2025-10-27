// bridge.js — runs in the page world
(function () {
    const ORIGIN = location.origin;

    window.addEventListener("message", async (event) => {
        const data = event.data;
        if (!data || data.__ytai !== true || data.type !== "YT_SUMMARIZE_REQUEST") return;

        const { reqId, text, opts } = data;

        function respond(payload) {
            window.postMessage({ __ytai: true, type: "YT_SUMMARIZE_RESPONSE", reqId, ...payload }, ORIGIN);
        }

        try {
            // Modern feature checks
            if (!("Summarizer" in self) || typeof self.Summarizer?.create !== "function") {
                respond({ ok: false, message: "Summarizer API present, but no Summarizer.create(). Update Chrome or flags." });
                return;
            }

            // Optional availability probe (not present in very early builds)
            try {
                const avail = await self.Summarizer.availability?.(opts || {});
                if (avail && avail.available === "no") {
                    respond({ ok: false, message: "Summarizer available: no (model not ready on this device/profile)." });
                    return;
                }
            } catch {}

            // Create and summarize (global API, no window.ai)
            const summarizer = await self.Summarizer.create({
                type: "key-points",   // "headline" | "teaser" | "paragraph" etc
                length: "medium",     // "short" | "medium" | "long"
                format: "markdown",   // "plain-text" | "markdown"
                ...(opts || {})
            });

            const res = await summarizer.summarize(text);
            respond({ ok: true, text: typeof res === "string" ? res : String(res) });
        } catch (err) {
            respond({ ok: false, message: `Summarizer error: ${err?.message || err}` });
        }
    });
})();
