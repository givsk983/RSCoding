// 给动手的 AI 用的看不见的窗口：打开它在副本里做好的网页，看文字和报错，点一点、填一填，需要时截图。由后台的 src/look.ts 指挥。
// 网页是 AI 写的，也可能夹着依赖里别人写的代码，所以按“它会想办法把东西传出去”来防：
// - 只通到这份预览自己的地址。两道各自都拦得住：先按地址拦；所有流量又只能走后台开的那道门（代理），门那边只通预览。
// - 域名一律不查。网页能把内容写进域名里，光是查一下就传出去了。
// - WebRTC 不许绕开那道门。
// - 每次都用全新的、只放在内存里的浏览数据，不带任何登录，关掉就没了。
// - 什么权限都不给，不许下载、开新窗口、打开别的 app。提示、打印、选文件这些窗口，一个都不会出现在用户的屏幕上。
// 2026-12-25 在 Electron 45.8.2 上真的让网页往外闯过，逐项写在 tests/look-limits.mjs。改动这里、升级 Electron 之后都要跑。
import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { app, BrowserWindow, session } from "electron";
import { reader, tame } from "./reader.js";

// 整个 app 都不查域名。渐识渐行自己的窗口只连 127.0.0.1，用不着；后台连各家 AI 用的是另一套，不受影响。
app.commandLine.appendSwitch("host-resolver-rules", "MAP * ~NOTFOUND , EXCLUDE 127.0.0.1");

const SIZES = { wide: [1280, 800], phone: [390, 844] };
/** 打开网页最多等多久；一般的一步最多等多久，再久就是网页卡死了；等加载完最多等多久（毫秒）。 */
const [OPEN_MS, CALL_MS, SETTLE_MS] = [20_000, 8_000, 6_000];
/** 停下来这么久没有新的请求，就当作加载完了。 */
const QUIET_MS = 350;
const MAX_NOTES = 30;

const HUNG = "网页卡住了，没有反应，可能有停不下来的循环。已经关掉它，改好之后重新用 open_page 打开";

/** 告诉 AI 的原因，直接写成话。 */
class LookError extends Error {}

const looks = new Map();

// ---------- 开窗口 ----------

class Look {
  /** 控制台报错、没加载到的、被拦住的外网地址、弹窗之类的，每次报告完就清空。 */
  notes = { errors: [], failed: [], outside: [], said: [] };
  /** 还没加载完的请求，只记这份预览自己的。old 是等过一次还没来的，下次不再为它等：可能是故意一直不回答的那种。 */
  pending = new Map();
  moved = Date.now();
  gone = "";
  /** 网页没了：正在等的都不用再等。 */
  ended = Promise.withResolvers();
  world = undefined;

  constructor(url, door) {
    const { port } = new URL(url);
    const hosts = [`localhost:${port}`, `127.0.0.1:${port}`];
    this.url = url;
    this.hosts = hosts;
    this.mine = (address, kinds = ["http:"]) => {
      const to = URL.parse(address);
      return Boolean(to) && kinds.includes(to.protocol) && hosts.includes(to.host);
    };
    const browsing = this.session = session.fromPartition(`look-${randomUUID()}`, { cache: false }); // 不写 persist: 就只放在内存里
    this.ready = browsing.setProxy({ mode: "fixed_servers", proxyRules: `127.0.0.1:${door}`, proxyBypassRules: "<-loopback>" }); // 本机的地址默认不走代理，这里要它也走
    browsing.webRequest.onBeforeRequest(({ url: to }, answer) => {
      const fine = this.mine(to, ["http:", "ws:"]);
      if (!fine) this.note("outside", to);
      answer({ cancel: !fine });
    });
    // 浏览器自带的“沙盒网页”：没写 allow-modals，提示、打印这些窗口就都弹不出来，网页里再套一层网页也一样。
    browsing.webRequest.onHeadersReceived(({ responseHeaders, resourceType }, answer) => answer(!/frame/i.test(resourceType) ? {} : {
      responseHeaders: { ...responseHeaders, "Content-Security-Policy": [
        ...Object.entries(responseHeaders ?? {}).filter(([name]) => /^content-security-policy$/i.test(name)).flatMap(([, value]) => value),
        "sandbox allow-scripts allow-same-origin allow-forms allow-popups allow-downloads",
      ] },
    }));
    browsing.setPermissionRequestHandler((_, permission, answer) => answer(false));
    browsing.setPermissionCheckHandler(() => false);
    browsing.setDevicePermissionHandler(() => false);
    browsing.setDisplayMediaRequestHandler((_, answer) => answer({}));
    browsing.on("will-download", (event, item) => {
      this.note("said", ["download", item.getFilename()]);
      event.preventDefault();
    });

    const [width, height] = SIZES.wide;
    this.win = new BrowserWindow({
      show: false, width, height, useContentSize: true, fullscreenable: false, focusable: false, skipTaskbar: true, title: "",
      webPreferences: {
        session: browsing, sandbox: true, contextIsolation: true, nodeIntegration: false, webviewTag: false, spellcheck: false,
        offscreen: true, // 只在内存里画，不会出现在屏幕上
        disableDialogs: true, backgroundThrottling: false,
      },
    });
    this.win.excludedFromShownWindowsMenu = true;
    const page = this.page = this.win.webContents;
    page.setAudioMuted(true);
    page.setWebRTCIPHandlingPolicy("disable_non_proxied_udp");
    // 和平时用的浏览器一样，有的网页会认出 Electron，换一种走法。
    page.setUserAgent(page.getUserAgent().replace(/\s(?!Chrome|Safari|AppleWebKit|Mozilla)[^\s()/]+\/[\d.]+(?=\s)/g, ""));
    page.setWindowOpenHandler(({ url: to }) => {
      const own = this.mine(to) || to === "about:blank";
      this.note(own ? "said" : "outside", own ? ["popup", this.short(to)] : to);
      return { action: "deny" };
    });
    const keepIn = (event) => {
      if (this.mine(event.url)) return;
      event.preventDefault();
      this.note("outside", event.url);
    };
    for (const name of ["will-navigate", "will-frame-navigate", "will-redirect"]) page.on(name, keepIn);
    page.on("will-prevent-unload", (event) => event.preventDefault()); // 网页说“先别走”，不理它
    page.on("render-process-gone", () => this.lost("网页崩溃了，可能占用了太多内存"));
    this.win.on("closed", () => this.lost("网页把自己关掉了"));
    this.ended.promise.catch(() => {});
    page.debugger.on("message", (_, method, params) => this.heard(method, params));
  }

  lost(why) {
    this.gone ||= why;
    this.ended.reject(new LookError(this.gone));
  }

  /** 等一件事，太久就不等了。 */
  async within(ms, promise, why) {
    const done = new AbortController();
    try {
      return await Promise.race([promise, this.ended.promise, sleep(ms, undefined, { signal: done.signal }).then(() => { throw new LookError(why); })]);
    } finally {
      done.abort();
    }
  }

  note(kind, what) {
    const list = this.notes[kind];
    const key = JSON.stringify(what);
    if (list.length < MAX_NOTES && !list.some((one) => JSON.stringify(one) === key)) list.push(what);
  }

  /** 自己的地址只写路径。 */
  short(address) {
    const { pathname, search } = URL.parse(address) ?? { pathname: address, search: "" };
    return (pathname + search).slice(0, 160);
  }

  /** 报错只留头几行，自己的地址只写路径。 */
  words = (text) => String(text).split("\n").slice(0, 3).join(" ").replace(/\s+/g, " ").replaceAll(new URL(this.url).origin, "").slice(0, 300);

  heard(method, params) {
    if (method === "Runtime.exceptionThrown") {
      const { text, exception, url, lineNumber } = params.exceptionDetails;
      const what = this.words(exception?.description ?? exception?.value ?? text);
      this.note("errors", `${what}${url && !what.includes(this.short(url)) ? `（${this.short(url)} 第 ${lineNumber + 1} 行）` : ""}`);
    } else if (method === "Runtime.consoleAPICalled" && (params.type === "error" || params.type === "assert")) {
      this.note("errors", params.args.map(({ value, description, type, preview }) => (
        preview && preview.subtype !== "error" ? `{${preview.properties.map((one) => `${one.name}: ${one.value}`).join(", ")}}` : this.words(value ?? description ?? type)
      )).join(" ").slice(0, 300));
    } else if (method === "Log.entryAdded") {
      const { level, source, text, url } = params.entry;
      if (level === "error" && source !== "network") this.note("errors", `${this.words(text)}${url ? `（${this.short(url)}）` : ""}`);
    } else if (method === "Network.requestWillBeSent") {
      this.pending.delete(params.requestId); // 被转去别处的，编号还是原来那个
      if (params.type === "EventSource" || !this.mine(params.request.url)) return;
      this.moved = Date.now();
      this.pending.set(params.requestId, { url: params.request.url, old: false });
    } else if (method === "Network.responseReceived") {
      const { status, url } = params.response;
      // 没写网页图标时，浏览器会自己去要 favicon.ico，不算毛病。
      if (status >= 400 && this.mine(url) && !url.endsWith("/favicon.ico")) this.note("failed", `${this.short(url)}（${status}）`);
      // 会一直开着的；还有网页自己去要、要到了却没读内容的，浏览器不会说它加载完了。
      if (/event-stream/.test(params.response.mimeType) || params.type === "Fetch") {
        this.pending.delete(params.requestId);
        this.moved = Date.now();
      }
    } else if (method === "Network.loadingFinished" || method === "Network.loadingFailed") {
      const url = this.pending.get(params.requestId)?.url;
      if (!url) return;
      this.moved = Date.now();
      this.pending.delete(params.requestId);
      if (params.errorText && !params.canceled && !params.blockedReason) this.note("failed", `${this.short(url)}（${params.errorText.replace("net::", "")}）`);
    } else if (method === "Page.frameNavigated" && !params.frame.parentId) {
      this.world = undefined;
    } else if (method === "Page.fileChooserOpened") {
      this.note("said", ["file"]);
    } else if (method === "Runtime.bindingCalled") {
      try {
        const [kind, text] = JSON.parse(params.payload);
        if (["alert", "confirm", "prompt", "print", "copy"].includes(kind)) this.note("said", [kind, String(text ?? "").slice(0, 200)]);
      } catch { /* 网页乱叫的 */ }
    }
  }

  // ---------- 和网页说话 ----------

  async send(method, params = {}, ms = CALL_MS) {
    if (this.gone) throw new LookError(this.gone);
    try {
      return await this.within(ms, this.page.debugger.sendCommand(method, params), HUNG);
    } catch (error) {
      if (error.message === HUNG) this.lost(HUNG); // 马上关掉，不让它一直占着处理器
      if (this.gone) throw new LookError(this.gone);
      throw error;
    }
  }

  /** 在网页里单独的一层运行 reader 里的一样，网页自己的代码碰不到。 */
  async ask(name, ...args) {
    for (let again = false; ; again = true) {
      try {
        if (!this.world) {
          const { frameTree } = await this.send("Page.getFrameTree");
          const { executionContextId } = await this.send("Page.createIsolatedWorld", { frameId: frameTree.frame.id, worldName: "jianshi" });
          await this.send("Runtime.evaluate", { contextId: executionContextId, expression: `globalThis.eyes ??= (${reader})(); 1` });
          this.world = executionContextId;
        }
        const { result, exceptionDetails } = await this.send("Runtime.callFunctionOn", {
          executionContextId: this.world, returnByValue: true, functionDeclaration: "(name, ...args) => eyes[name](...args)", arguments: [name, ...args].map((value) => ({ value })),
        });
        if (!exceptionDetails) return result.value;
        throw new LookError(String(exceptionDetails.exception?.description ?? exceptionDetails.text).split("\n")[0].replace(/^\w*Error: /, ""));
      } catch (error) {
        // 正好换了一页，再来一次。
        if (again || error instanceof LookError) throw error;
        this.world = undefined;
        await this.settle();
      }
    }
  }

  /** 等网页安静下来。 */
  async settle(max = SETTLE_MS) {
    const end = Date.now() + max;
    this.moved = Date.now();
    while (Date.now() < end && !this.gone) {
      await sleep(50);
      if (![...this.pending.values()].some(({ old }) => !old) && Date.now() - this.moved > QUIET_MS && !this.page.isLoadingMainFrame()) return;
    }
    for (const one of this.pending.values()) one.old = true;
  }

  async fit(phone) {
    const [width, height] = phone ? SIZES.phone : SIZES.wide;
    this.phone = phone;
    this.win.setContentSize(width, height);
    await this.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: phone });
  }

  async open(phone) {
    await this.ready;
    const { page } = this;
    await page.loadURL("about:blank"); // 还没有网页时，下面这些没人应
    page.debugger.attach("1.3");
    const channel = `say${randomUUID().replaceAll("-", "")}`;
    for (const domain of ["Page", "Runtime", "Network", "Log"]) await this.send(`${domain}.enable`);
    await this.send("Page.setInterceptFileChooserDialog", { enabled: true }); // 选文件的窗口不弹出来
    await this.send("Runtime.addBinding", { name: channel });
    await this.send("Page.addScriptToEvaluateOnNewDocument", { source: `(${tame})(${JSON.stringify(channel)})` });
    await this.send("Emulation.setFocusEmulationEnabled", { enabled: true });
    await this.fit(phone);
    await this.go(() => page.loadURL(this.url));
  }

  /** 换一页，等它加载完。 */
  async go(move) {
    this.pending.clear();
    let failure;
    // 等太久也接着看：可能只是有一张图一直没回应。
    await this.within(OPEN_MS, Promise.resolve(move()).catch((error) => { failure = error; }), "").catch(() => {});
    if (this.gone) throw new LookError(this.gone);
    if (failure && failure.code !== "ERR_ABORTED") throw new LookError(`打不开：${failure.code ?? failure.message}`);
    await this.settle();
  }

  // ---------- 动手 ----------

  async mouse(type, { x, y }, more = {}) {
    await this.send("Input.dispatchMouseEvent", { type, x, y, ...more });
  }

  async press(key) {
    const shift = /^shift\+/i.test(key);
    const name = key.replace(/^shift\+/i, "");
    const known = Object.keys(KEYS).find((one) => one.toLowerCase() === name.toLowerCase());
    if (!known && [...name].length !== 1) throw new LookError(`不认识这个键：${key.slice(0, 20)}。能按 ${Object.keys(KEYS).join("、")}，或者单个字`);
    const [code, number, text] = known ? KEYS[known] : [/^[a-z]$/i.test(name) ? `Key${name.toUpperCase()}` : /^\d$/.test(name) ? `Digit${name}` : "", name.toUpperCase().charCodeAt(0), name];
    const common = { key: known === "Space" ? " " : known ?? name, code, windowsVirtualKeyCode: number, modifiers: shift ? 8 : 0 };
    await this.send("Input.dispatchKeyEvent", { type: text ? "keyDown" : "rawKeyDown", ...common, ...(text && { text }) });
    await this.send("Input.dispatchKeyEvent", { type: "keyUp", ...common });
  }

  /** 做一步，返回做了什么。 */
  async step({ do: what, on = "", text = "" }) {
    if (what === "click" || what === "hover") {
      const spot = await this.ask("aim", on, what === "hover");
      await this.mouse("mouseMoved", spot);
      if (what === "hover") return `把鼠标放到了${spot.called}上`;
      await this.mouse("mousePressed", spot, { button: "left", clickCount: 1 });
      await this.mouse("mouseReleased", spot, { button: "left", clickCount: 1 });
      return `点了${spot.called}`;
    }
    if (what === "type") {
      const { called, done } = await this.ask("focus", on, text);
      if (!done) await (text ? this.send("Input.insertText", { text }) : this.press("Backspace"));
      return text ? `在${called}里填了“${text.slice(0, 40)}”` : `清空了${called}`;
    }
    if (what === "choose") return `在${(await this.ask("choose", on, text)).called}里选了“${text.slice(0, 40)}”`;
    if (what === "press") {
      const { called } = on ? await this.ask("hold", on) : { called: "" };
      await this.press(text);
      return `${called ? `在${called}上` : ""}按了 ${text}`;
    }
    if (what === "scroll") {
      const { called } = await this.ask("scroll", on, text || "down");
      return called ? `滚到了${called}` : `滚动了（${text || "down"}）`;
    }
    if (what === "wait") {
      const seconds = Math.min(Math.max(Number(text) || 1, 0.1), 5);
      await Promise.race([sleep(seconds * 1000), this.ended.promise]);
      return `等了 ${seconds} 秒`;
    }
    if (what === "reload" || what === "back") {
      const { navigationHistory: past } = this.page;
      if (what === "back" && !past.canGoBack()) throw new LookError("前面没有网页了");
      await this.go(() => (what === "back" ? past.goBack() : this.page.reload()));
      return what === "back" ? "退回了上一页" : "刷新了网页";
    }
    throw new LookError(`没有这一步：${String(what).slice(0, 20)}`);
  }

  async act({ steps, view, phone }) {
    const done = [];
    let stuck = "";
    if (phone !== undefined && phone !== this.phone) {
      await this.fit(phone);
      await this.settle();
    }
    for (const step of steps) {
      try {
        done.push(await this.step(step));
        await this.settle();
      } catch (error) {
        if (this.gone || !(error instanceof LookError)) throw error;
        stuck = error.message;
        break;
      }
    }
    return { done, stuck, ...await this.report(view) };
  }

  /** 网页现在的样子，和上次报告之后出的事。 */
  async report(view) {
    const seen = await this.ask("read", { layout: view === "layout", phone: this.phone });
    // 编号要和文字里的对得上，所以先看字再截图。
    const picture = view === "picture" ? (await this.send("Page.captureScreenshot", { format: "jpeg", quality: 70 })).data : undefined;
    const { notes } = this;
    this.notes = { errors: [], failed: [], outside: [], said: [] };
    return { ...seen, ...notes, waiting: [...this.pending.values()].map(({ url }) => this.short(url)), phone: this.phone, ...(picture && { picture }) };
  }

  /** AI 去改代码的那段时间没人看，不用一直画，省得占着处理器。 */
  rest(still) {
    if (!this.gone && !this.win.isDestroyed()) this.page.setFrameRate(still ? 5 : 60);
  }

  close() {
    this.lost("网页已经关了");
    if (!this.win.isDestroyed()) this.win.destroy();
    this.session.closeAllConnections().catch(() => {});
    this.session.clearStorageData().catch(() => {});
  }
}

/** 键的名字、编号和会打出来的字。 */
const KEYS = {
  Enter: ["Enter", 13, "\r"], Tab: ["Tab", 9], Escape: ["Escape", 27], Backspace: ["Backspace", 8], Delete: ["Delete", 46], Space: ["Space", 32, " "],
  ArrowUp: ["ArrowUp", 38], ArrowDown: ["ArrowDown", 40], ArrowLeft: ["ArrowLeft", 37], ArrowRight: ["ArrowRight", 39],
  Home: ["Home", 36], End: ["End", 35], PageUp: ["PageUp", 33], PageDown: ["PageDown", 34],
};

/**
 * 后台要做的一件事。look 是哪一件事的窗口，每件事只有一个。
 * 返回看到的；没做成时返回 { problem }，是直接告诉 AI 的话。
 */
export async function look({ look: id, call, url, door, phone, steps, view }) {
  try {
    if (call === "open") {
      closeLook(id);
      const one = new Look(url, door);
      looks.set(id, one);
      await one.open(Boolean(phone));
      return await one.report("text").finally(() => one.rest(true));
    }
    if (call === "act") {
      const one = looks.get(id);
      if (!one) throw new LookError("网页没有开着，先用 open_page 打开");
      one.rest(false);
      return await one.act({ steps, view, phone }).finally(() => one.rest(true));
    }
    closeLook(id);
    return {};
  } catch (error) {
    if (!(error instanceof LookError)) console.error("看网页时出错：", error);
    if (call === "open" || looks.get(id)?.gone) closeLook(id);
    return { problem: error instanceof LookError ? error.message : "看网页的窗口出了点问题" };
  }
}

function closeLook(id) {
  looks.get(id)?.close();
  looks.delete(id);
}

/** 退出前全部关掉。 */
export const closeLooks = () => { for (const id of looks.keys()) closeLook(id); };
