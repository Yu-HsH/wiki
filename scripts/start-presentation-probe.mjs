import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

export async function captureStart(context, decodeDelay = 0) {
  await context.addInitScript(delay => {
    const samples = [];
    const add = (detail) => samples.push({ wall:Date.now(), ...detail });
    window.startTimeline = samples;
    if (delay) {
      const fetchAudio = window.fetch.bind(window), goBuffers = new WeakSet();
      window.fetch = async (...args) => {
        const response = await fetchAudio(...args);
        if (String(args[0]).endsWith("/audio/game-start.wav")) {
          const read = response.arrayBuffer.bind(response);
          response.arrayBuffer = async () => {
            const buffer = await read();
            goBuffers.add(buffer);
            return buffer;
          };
        }
        return response;
      };
      const decode = AudioContext.prototype.decodeAudioData;
      AudioContext.prototype.decodeAudioData = async function(buffer, ...args) {
        if (goBuffers.has(buffer)) {
          // Tie decode completion to this cue's actual UI, including preload requests.
          const expires = Date.now() + 12000;
          while (!document.querySelector(".item-race-go") &&
            document.querySelector(".countdown-number")?.textContent !== "시작!" &&
            Date.now() < expires) await new Promise(resolve => setTimeout(resolve, 20));
          add({type:"audio-decode", phase:"waiting", delay});
          await new Promise(resolve => setTimeout(resolve, delay));
          add({type:"audio-decode", phase:"released"});
        }
        return decode.call(this, buffer, ...args);
      };
    }
    window.addEventListener("wiki-race-audio", ({ detail:{ type, sound, reason } }) => {
      if (["reveal", "tick", "go"].includes(sound)) add({ type, sound, ...(reason && { reason }) });
    });
    const pick = () => document.querySelector('[data-scene="group-start"]');
    const visible = (el) => {
      if (!el || document.hidden) return false;
      const rect = el.getBoundingClientRect();
      const css = getComputedStyle(el);
      return rect.width > 0 && rect.height > 0 && rect.bottom > 0 &&
        rect.right > 0 && rect.left < innerWidth && rect.top < innerHeight &&
        css.visibility === "visible" && css.display !== "none" && Number(css.opacity) > 0;
    };
    let previous = "";
    const sample = () => {
      const overlay = pick();
      const countdown = document.querySelector(".countdown-number")?.textContent;
      const activity = document.querySelector(".wr-race-hud, .item-race-slot");
      const lobby = Array.from(document.querySelectorAll("button")).some(button =>
        ["게임 시작", "경기 시작"].includes(button.textContent.trim()));
      const phase = overlay ? "picking" : countdown ?
        (countdown === "시작!" ? "go" : countdown === "시작 확인 중" ? "confirmation" : "countdown")
        : lobby ? "waiting" : activity ? "playing" : "loading/recovery";
      const reel = (role) => {
        if (!visible(overlay) || overlay.dataset.cinematicActive !== "true") return null;
        const box = overlay.querySelector('[data-reel="' + role + '"]');
        if (box?.dataset.locked === "true" && visible(box.querySelector(".reel-final"))) return "shown";
        if (box?.dataset.moving === "true" && visible(box.querySelector(".reel-window"))) return "moving";
        return null;
      };
      const first = reel("start"), goal = reel("target");
      const frame = { type:"ui", phase, hidden:document.hidden, overlayVisible:visible(overlay),
        animation:visible(overlay) && overlay?.dataset.cinematicActive === "true",
        ...(first && { start:first }), ...(goal && { target:goal }),
        ...(countdown && !overlay && { countdown }) };
      const snapshot = JSON.stringify(frame);
      if (snapshot !== previous) { add(frame); previous = snapshot; }
    };
    // Watch for mount/unmount and sample actual reel styles after animation frames.
    new MutationObserver(sample).observe(document, { childList:true, subtree:true });
    setInterval(sample, 25);
    document.addEventListener("visibilitychange", sample);
  }, decodeDelay);
}

export function timeline() {
  const started = Date.now();
  const samples = [];
  return {
    record: detail => samples.push({ wall:Date.now(), ...detail }),
    async collect(page, browserLabel = "player") {
      const current = await page.evaluate(() => window.startTimeline ?? []);
      samples.push(...current.map(event => ({ ...event, browser:browserLabel })));
    },
    async write(name) {
      const { START_TIMELINE_DIR:dir, START_TIMELINE_SHA:revision } = process.env;
      if (!dir) return;
      await mkdir(dir, { recursive:true });
      const events = samples.sort((left,right)=>left.wall-right.wall)
        .map(({wall,...event}) => ({ ms:wall-started,...event }));
      await writeFile(join(dir, name+".json"), JSON.stringify({ revision, name, events },null,2)+"\n");
    },
  };
}

export async function switchTab(page, other, hide, trace) {
  await (hide ? other : page).bringToFront();
  // This browser's Playwright profile may leave both pages visible even when the active tab changes.
  const native = await page.evaluate(() => document.hidden);
  if (hide && !native) {
    await page.evaluate(() => {
      window.fixtureHidden = true;
      Object.defineProperties(document, {
        hidden:{ configurable:true, get:() => window.fixtureHidden },
        visibilityState:{ configurable:true, get:() => window.fixtureHidden ? "hidden" : "visible" },
      });
      document.dispatchEvent(new Event("visibilitychange"));
    });
  } else if (!hide) {
    await page.evaluate(() => {
      if (!window.fixtureHidden) return;
      delete window.fixtureHidden;
      delete document.hidden;
      delete document.visibilityState;
      document.dispatchEvent(new Event("visibilitychange"));
    });
  }
  trace.record({ type:"tab", hidden:hide, visibility:hide && native ? "browser" : "fixture-if-needed" });
  assert.equal(await page.evaluate(() => document.hidden), hide);
}

export const cueCount = (page, sound) => page.evaluate(name => window.startTimeline
  .filter(event => event.type === "sfx" && event.sound === name).length, sound);

export async function expectSilentBackground(page) {
  const events = await page.evaluate(() => window.startTimeline);
  assert.ok(events.some(event => event.hidden), "hidden interval was not observed");
  assert.ok(events.every(event => !event.hidden || !event.animation), "a hidden tab animated the course");
  assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem("wiki-race-result-motion-v1") || "[]")
    .some(key => key.startsWith("scene:start:group:"))), false, "hidden course was recorded as seen");
}

export async function expectCourse(page) {
  const events = await page.evaluate(() => window.startTimeline);
  const find = (role, state) => events.findIndex(event => event.animation && event[role] === state);
  assert.ok(find("start", "moving") >= 0, "start document reel never moved visibly");
  assert.ok(find("start", "shown") > find("start", "moving"), "start document was not revealed");
  assert.ok(find("target", "moving") >= find("start", "shown"), "target document reel did not follow start reveal");
  assert.ok(find("target", "shown") > find("target", "moving"), "target document was not revealed");
}
