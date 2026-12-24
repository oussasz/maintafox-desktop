// Reads the app's first screen through the web view's debugging port: its language, its text and a
// picture of it. Exit 0: a French page with text; 2: another page; 1: it could not be read.
import { writeFileSync } from "node:fs";

const [port, png, txt] = process.argv.slice(2);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function target() {
  for (let i = 0; i < 30; i++) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
      const page = list.find((t) => t.type === "page");
      if (page) return page;
    } catch {
      // The web view is not listening yet.
    }
    await sleep(1000);
  }
  throw new Error("no page on the debugging port");
}

const ws = new WebSocket((await target()).webSocketDebuggerUrl);
await new Promise((resolve, reject) => {
  ws.onopen = resolve;
  ws.onerror = () => reject(new Error("debugging connection refused"));
});

let id = 0;
const waiting = new Map();
ws.onmessage = (event) => {
  const message = JSON.parse(event.data);
  waiting.get(message.id)?.(message);
  waiting.delete(message.id);
};
const send = (method, params) =>
  new Promise((resolve, reject) => {
    const sent = ++id;
    const timer = setTimeout(() => reject(new Error(`${method}: no answer`)), 30_000);
    waiting.set(sent, (message) => {
      clearTimeout(timer);
      if (message.error) reject(new Error(`${method}: ${message.error.message}`));
      else resolve(message.result);
    });
    ws.send(JSON.stringify({ id: sent, method, params }));
  });

// Wait until the screen has text and stops changing (the splash screen goes first).
let page = { lang: "", text: "" };
let same = 0;
for (let i = 0; i < 60 && same < 3; i++) {
  await sleep(2000);
  const read = await send("Runtime.evaluate", {
    expression:
      "JSON.stringify({ lang: document.documentElement.lang, text: document.body.innerText })",
    returnByValue: true,
  });
  const next = JSON.parse(read.result.value);
  same = next.text.trim() && next.text === page.text ? same + 1 : 0;
  page = next;
}

const shot = await send("Page.captureScreenshot", { format: "png" });
writeFileSync(png, Buffer.from(shot.data, "base64"));
writeFileSync(txt, page.text);
ws.close();

console.log(`page language: ${page.lang}`);
console.log(`page text: ${page.text.replace(/\s+/g, " ").trim().slice(0, 300)}`);
process.exit(page.lang.startsWith("fr") && page.text.trim() ? 0 : 2);
