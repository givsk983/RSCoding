// 替 AI 看网页：把看得见的文字、能点能填的东西写成一行一行的字，找出常见的毛病。由 looker.js 放进网页里运行。
// 它在网页里单独的一层，网页自己的代码碰不到它，也改不了它看到的结果。

/** 整个函数会变成文字送进网页，所以里面不能用外面的任何东西。 */
export function reader() {
  const clip = (text, max) => (text.length > max ? `${text.slice(0, max)}…` : text);
  const tidy = (text) => String(text ?? "").replace(/\s+/g, " ").trim();
  const quote = (text) => `“${clip(tidy(text), 80)}”`;
  const style = (el) => getComputedStyle(el);
  const seen = (el, opacity = true) => el.checkVisibility({ checkOpacity: opacity, checkVisibilityCSS: true });

  // ---------- 能点能填的 ----------

  const SKIP = new Set(["SCRIPT", "STYLE", "TEMPLATE", "NOSCRIPT", "HEAD", "LINK", "META", "TITLE"]);
  const ROLES = {
    button: "按钮", link: "链接", checkbox: "勾选框", radio: "单选", switch: "开关", tab: "标签", menuitem: "菜单项", menuitemcheckbox: "菜单项",
    menuitemradio: "菜单项", option: "选项", combobox: "下拉框", textbox: "输入框", searchbox: "输入框", slider: "滑块", spinbutton: "输入框", treeitem: "条目",
  };
  /** 直接写进去的，不用一个字一个字打。 */
  const SET = ["color", "date", "time", "datetime-local", "month", "week", "range"];

  /** 是哪一种能点能填的东西；都不是就没有。 */
  function kindOf(el) {
    const tag = el.tagName;
    if (tag === "INPUT") {
      if (el.type === "hidden") return undefined;
      if (["button", "submit", "reset", "image"].includes(el.type)) return "button";
      if (el.type === "checkbox" || el.type === "radio" || el.type === "file") return el.type;
      return SET.includes(el.type) ? "set" : "textbox";
    }
    if (tag === "TEXTAREA") return "textbox";
    if (tag === "SELECT") return "select";
    if (tag === "BUTTON" || tag === "SUMMARY") return "button";
    if (tag === "A" && el.hasAttribute("href")) return "link";
    if (el.isContentEditable && !el.parentElement?.isContentEditable) return "textbox";
    const role = el.getAttribute("role");
    if (ROLES[role]) return role;
    if (tag === "LABEL") return el.control && !seen(el.control, false) ? "area" : undefined; // 真正的框藏起来了，点的是这行字
    if (el.hasAttribute("onclick")) return "area";
    // 用代码接上点击的，看鼠标的样子猜。
    return style(el).cursor === "pointer" && el.parentElement && style(el.parentElement).cursor !== "pointer" ? "area" : undefined;
  }

  function nameOf(el) {
    const by = (el.getAttribute("aria-labelledby") ?? "").split(/\s+/).map((id) => id && document.getElementById(id)?.innerText).filter(Boolean).join(" ");
    const labels = [...(el.labels ?? [])].map((label) => label.innerText).join(" ");
    const own = /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName) || el.isContentEditable ? "" : el.innerText;
    const button = el.tagName === "INPUT" && kindOf(el) === "button" ? el.value || { submit: "提交", reset: "重置" }[el.type] : "";
    const picture = el.querySelector?.("img[alt], svg[aria-label], svg title");
    return tidy([el.getAttribute("aria-label"), by, labels, own, button, picture?.getAttribute("alt") ?? picture?.getAttribute("aria-label") ?? picture?.textContent,
      el.placeholder, el.title, el.name].find((one) => tidy(one)));
  }

  /** 这一次看到的能点能填的东西，编号从 1 开始。 */
  let items = [];

  function describe(el, kind) {
    const name = nameOf(el);
    items.push({ el, kind, name });
    const role = el.getAttribute("role");
    const what = { select: "下拉框", file: "选文件", set: "输入框", area: "可以点的" }[kind] ?? ROLES[kind] ?? "按钮";
    const notes = [];
    const off = el.disabled || el.getAttribute("aria-disabled") === "true";
    if (off) notes.push("不能点");
    if (kind === "select") {
      const options = [...el.options].map((option) => tidy(option.text));
      notes.push(`选着${quote(el.selectedOptions[0]?.text ?? "")}，可选：${clip(options.slice(0, 15).join("、"), 200)}${options.length > 15 ? ` 等 ${options.length} 个` : ""}`);
    } else if (kind === "checkbox" || kind === "radio" || role === "switch") {
      const on = el.checked ?? el.getAttribute("aria-checked") === "true";
      notes.push(on ? (kind === "radio" ? "选着" : "勾上了") : (kind === "radio" ? "没选" : "没勾"));
    } else if (kind === "textbox" || kind === "set") {
      const value = el.type === "password" ? "•".repeat(el.value.length) : el.value ?? el.innerText;
      notes.push(tidy(value) ? `写着${quote(value)}` : "空着");
      if (kind === "set") notes.push({ range: `${el.min || 0} 到 ${el.max || 100}` }[el.type] ?? el.type);
      if (el.readOnly) notes.push("只能看");
    }
    if (el.matches?.(":user-invalid")) notes.push(`填得不对：${tidy(el.validationMessage)}`);
    if (el.getAttribute("aria-expanded")) notes.push(el.getAttribute("aria-expanded") === "true" ? "展开着" : "收着");
    if (el.getAttribute("aria-selected") === "true" || (el.getAttribute("aria-current") ?? "false") !== "false") notes.push("当前");
    return `[${items.length}]${what}${name ? quote(name) : "（没有名字）"}${notes.length ? `（${notes.join("；")}）` : ""}`;
  }

  // ---------- 写成一行一行 ----------

  const hex = (color) => {
    const [r, g, b, a = 1] = (color.match(/[\d.]+/g) ?? [0, 0, 0, 0]).map(Number);
    return { rgb: [r, g, b], a, text: `#${[r, g, b].map((n) => Math.round(n).toString(16).padStart(2, "0")).join("")}` };
  };
  /** 底色：往上找到第一个涂了颜色的。底下是图片、或者半透明，说不准。 */
  function backOf(el) {
    for (let one = el; one; one = one.parentElement) {
      const { backgroundColor, backgroundImage } = style(one);
      if (backgroundImage !== "none") return undefined;
      const color = hex(backgroundColor);
      if (color.a > 0) return color.a === 1 ? color : undefined;
    }
    return hex("rgb(255, 255, 255)");
  }
  function boxOf(el) {
    const { left, top, width, height } = el.getBoundingClientRect();
    const { fontSize, color } = style(el);
    return `(${[left + scrollX, top + scrollY].map(Math.round).join(",")} ${Math.round(width)}×${Math.round(height)} ${Math.round(Number.parseFloat(fontSize))}px ${hex(color).text}/${backOf(el)?.text ?? "图"}) `;
  }

  /** layout：每一行前面加上位置、大小、字号和颜色，能点的单独一行。 */
  function write(layout) {
    items = [];
    const lines = [];
    let line = "";
    let mark = "";
    let cell = 0; // 在表格的格子里时不换行
    const end = (el) => {
      const text = tidy(line);
      if (text && cell) { line += " "; return; }
      if (text) lines.push({ text: clip((layout ? boxOf(el) : "") + mark + text, 400), el });
      line = "";
      if (text) mark = "";
    };
    const inside = (el) => { for (const child of (el.shadowRoot ?? el).childNodes) walk(child, el); };
    const walk = (node, parent) => {
      if (lines.length > 3000) return;
      if (node.nodeType === Node.TEXT_NODE) { line += node.data; return; }
      if (node.nodeType !== Node.ELEMENT_NODE || SKIP.has(node.tagName.toUpperCase())) return;
      const el = node;
      const tag = el.tagName.toUpperCase();
      const { display } = style(el);
      if (display === "contents") return el.assignedNodes?.().length ? el.assignedNodes().forEach((one) => walk(one, el)) : inside(el);
      const kind = kindOf(el);
      if (!seen(el, !kind)) return;
      if (kind && !el.firstElementChild && !el.getBoundingClientRect().width && !nameOf(el)) return; // 空的，看不见也点不到
      if (tag === "BR") return end(parent);
      const block = !/^(inline|ruby|none)/.test(display);
      if (kind) {
        if (layout || block) end(parent);
        const more = kind !== "select" && [...el.querySelectorAll("a[href], button, input, select, textarea, [role=button], [onclick]")].some((one) => one !== el.control && seen(one, false));
        const said = describe(el, kind);
        if (more) {
          // 里面还有别的能点的：先说这一整块能点，再说里面有什么。
          line += `[${items.length}]可以点的一块，里面有：`;
          end(el);
          inside(el);
        } else line += ` ${said} `;
        return layout || block ? end(el) : undefined;
      }
      if (tag === "IMG") {
        line += ` 图片${quote(el.alt || el.currentSrc.replace(/^data:.*/, "").split("/").pop() || "没有说明")} `;
        return layout ? end(el) : undefined;
      }
      if (tag === "SVG") {
        const name = el.getAttribute("aria-label") ?? el.querySelector("title")?.textContent;
        if (name) line += ` 图标${quote(name)} `;
        const texts = [...el.querySelectorAll("text")].map((one) => tidy(one.textContent)).filter(Boolean);
        if (texts.length) line += ` 图里的字：${clip(texts.join("、"), 200)} `;
        return;
      }
      if (tag === "CANVAS" || tag === "VIDEO" || tag === "AUDIO" || tag === "IFRAME") {
        end(parent);
        line = tag === "IFRAME" ? `嵌在里面的另一个网页${quote(el.title || el.src)}（看不到里面）` : `${{ CANVAS: "画布", VIDEO: "视频", AUDIO: "声音" }[tag]} ${el.clientWidth}×${el.clientHeight}`;
        return end(el);
      }
      if (tag === "TD" || tag === "TH") {
        if (tidy(line)) line += " | ";
        cell++;
        inside(el);
        cell--;
        return;
      }
      if (block) end(parent);
      if (/^H[1-6]$/.test(tag)) mark = `${"#".repeat(Number(tag[1]))} `;
      else if (display === "list-item") mark ||= "- ";
      inside(el);
      if (block) end(el);
      else if (display.startsWith("inline-")) line += " ";
    };
    if (document.body) walk(document.body, document.body);
    if (document.body) end(document.body);
    return lines;
  }

  // ---------- 找毛病 ----------

  const nick = (el) => {
    const at = items.findIndex((item) => item.el === el);
    const text = tidy(el.innerText) || el.alt || el.getAttribute("aria-label");
    const tag = el.tagName.toLowerCase();
    return at >= 0 ? `[${at + 1}]` : text ? quote(clip(tidy(text), 24)) : `<${tag}${typeof el.className === "string" && el.className ? ` class="${clip(el.className, 40)}"` : ""}>`;
  };
  const light = ([r, g, b]) => [r, g, b].map((n) => (n /= 255) <= 0.03928 ? n / 12.92 : ((n + 0.055) / 1.055) ** 2.4).reduce((sum, n, i) => sum + n * [0.2126, 0.7152, 0.0722][i], 0);
  const list = (els) => els.slice(0, 4).map(nick).join("、") + (els.length > 4 ? ` 等 ${els.length} 处` : "");

  /** 点这里，真正点到的是不是它。 */
  function pointOf(el) {
    // 真正的框很小或者看不见，点的是旁边的说明。
    const small = ({ width, height }) => width <= 1 || height <= 1;
    const target = small(el.getBoundingClientRect()) && el.labels?.length ? el.labels[0] : el;
    const { left, top, width, height } = [...target.getClientRects()].find((rect) => !small(rect)) ?? target.getBoundingClientRect();
    const [x, y] = [left + width / 2, top + height / 2];
    let hit = document.elementFromPoint(x, y);
    while (hit?.shadowRoot?.elementFromPoint(x, y) && hit.shadowRoot.elementFromPoint(x, y) !== hit) hit = hit.shadowRoot.elementFromPoint(x, y);
    const mine = hit && (target.contains(hit) || hit.closest("label")?.control === el);
    return { x, y, hit, mine, empty: small({ width, height }) };
  }

  function troubles(lines, phone) {
    const found = [];
    const wide = document.documentElement.clientWidth;
    const all = document.body ? [...document.body.querySelectorAll("*")].slice(0, 5000).filter((el) => !SKIP.has(el.tagName) && seen(el)) : [];
    if (phone && !document.querySelector('meta[name="viewport"]')) found.push("没有写给手机用的 viewport，手机上整个网页会缩得很小");
    if (document.scrollingElement?.scrollWidth > wide + 1) {
      const out = all.filter((el) => el.getBoundingClientRect().right + scrollX > wide + 1);
      const last = out.filter((el) => !out.some((one) => one !== el && el.contains(one)));
      // 框没伸出去、是里面的字伸出去了。
      const spill = last.length ? last : all.filter((el) => el.scrollWidth > el.clientWidth + 1 && el.clientWidth && style(el).overflowX === "visible" && !["HTML", "BODY"].includes(el.tagName));
      found.push(`网页比屏幕宽了 ${document.scrollingElement.scrollWidth - wide}，会左右晃${spill.length ? `。伸出去的：${list(spill)}` : ""}`);
    }
    const broken = [...document.images].filter((img) => img.complete && !img.naturalWidth && img.currentSrc && new URL(img.currentSrc, location.href).host === location.host && seen(img));
    if (broken.length) found.push(`图片没显示出来：${broken.slice(0, 4).map((img) => quote(img.getAttribute("src"))).join("、")}`);
    const cut = all.filter((el) => {
      if (el.clientWidth < 8 || ![...el.childNodes].some((node) => node.nodeType === Node.TEXT_NODE && tidy(node.data))) return false;
      const { overflowX, overflowY, textOverflow, webkitLineClamp } = style(el);
      const hidden = (value) => value === "hidden" || value === "clip";
      return (hidden(overflowX) && textOverflow !== "ellipsis" && el.scrollWidth > el.clientWidth + 3)
        || (hidden(overflowY) && webkitLineClamp === "none" && el.scrollHeight > el.clientHeight + 6);
    });
    if (cut.length) found.push(`字可能被切掉了一截：${list(cut)}`);
    const faint = lines.filter(({ el }) => {
      const back = backOf(el);
      const front = hex(style(el).color);
      if (!back || !tidy(el.innerText)) return false;
      const [a, b] = [light(front.rgb), light(back.rgb)];
      return front.a < 0.2 || (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05) < 1.6;
    }).map(({ el }) => el);
    if (faint.length) found.push(`字和底色太接近，可能看不清：${list([...new Set(faint)])}`);
    const under = items.filter(({ el }) => {
      const { top, bottom, left, right } = el.getBoundingClientRect();
      if (top < 0 || bottom > innerHeight || left < 0 || right > wide || style(el).pointerEvents === "none") return false;
      const { mine, empty } = pointOf(el);
      return !mine && !empty;
    }).map(({ el }) => el);
    if (under.length) found.push(`现在被别的东西盖住、点不到的：${list(under)}（开着弹层时是正常的）`);
    return found;
  }

  // ---------- 找到要点的那个 ----------

  function find(on) {
    const wanted = tidy(on);
    const number = wanted.match(/^\[?(\d{1,4})\]?$/)?.[1];
    const alive = ({ el }) => el.isConnected && seen(el, false);
    if (number && items[number - 1]) {
      const item = items[number - 1];
      if (alive(item)) return item;
      // 网页自己重新画过，换成新的那个。
      const { kind, name } = item;
      write(false);
      const same = items.filter((one) => one.kind === kind && one.name === name && alive(one));
      if (same.length === 1) return same[0];
      throw new Error(`[${number}] 已经不在网页上了，先看看现在的样子`);
    }
    write(false);
    const usable = items.filter(alive);
    const exact = usable.filter(({ name }) => name === wanted);
    const near = exact.length ? exact : usable.filter(({ name }) => name.includes(wanted));
    if (near.length === 1) return near[0];
    if (near.length) throw new Error(`有 ${near.length} 个“${clip(wanted, 30)}”，用编号说清楚是哪一个`);
    throw new Error(number ? `没有编号 ${number}` : `没找到能点能填的“${clip(wanted, 30)}”`);
  }

  const called = ({ el, kind, name }) => `${{ select: "下拉框", textbox: "输入框", set: "输入框", file: "选文件", area: "" }[kind] ?? ROLES[kind] ?? ""}${name ? quote(clip(name, 24)) : `<${el.tagName.toLowerCase()}>`}`;

  return {
    read({ layout, phone }) {
      const lines = write(layout);
      const { scrollHeight, clientWidth } = document.documentElement;
      return {
        title: clip(tidy(document.title), 80), path: clip(location.pathname + location.search + location.hash, 200), width: clientWidth,
        above: Math.round(scrollY), below: Math.max(0, Math.round(scrollHeight - scrollY - innerHeight)),
        lines: lines.map(({ text }) => text), troubles: troubles(lines, phone),
      };
    },
    /** 滚到它那里，说出点哪里。 */
    aim(on, hovering) {
      const item = find(on);
      const { el, kind } = item;
      if (!hovering) {
        if (kind === "select") throw new Error("这是下拉框，用 choose 选");
        if (kind === "set") throw new Error("这个框用 type 直接填，例如日期写 2026-01-31，颜色写 #ff0000");
        if (kind === "file") throw new Error("选文件的，这里试不了，在总结里说一声");
        if (el.disabled) throw new Error(`${called(item)}现在不能点`);
      }
      el.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
      const { x, y, hit, mine, empty } = pointOf(el);
      if (empty) throw new Error(`${called(item)}在网页上没有大小，点不到`);
      if (!mine) throw new Error(`${called(item)}被${hit ? nick(hit) : "别的东西"}盖住了，点不到`);
      return { x, y, called: called(item) };
    },
    /** 准备好打字：光标放进去，原来的字选中。已经直接写好的，返回 done。 */
    focus(on, text) {
      const item = find(on);
      const { el, kind } = item;
      if (kind !== "textbox" && kind !== "set") throw new Error(`${called(item)}不是能打字的地方`);
      if (el.disabled || el.readOnly) throw new Error(`${called(item)}现在不能填`);
      el.scrollIntoView({ block: "center", behavior: "instant" });
      el.focus();
      if (kind === "set") {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(el, text);
        if (el.value !== text && text) throw new Error(`${called(item)}不接受“${clip(text, 30)}”，它的类型是 ${el.type}`);
        for (const type of ["input", "change"]) el.dispatchEvent(new Event(type, { bubbles: true }));
        return { called: called(item), done: true };
      }
      if (el.select) el.select();
      else getSelection().selectAllChildren(el);
      return { called: called(item), done: false };
    },
    choose(on, text) {
      const item = find(on);
      const { el, kind } = item;
      if (kind !== "select") throw new Error(`${called(item)}不是下拉框，用 click 点`);
      const wanted = tidy(text);
      const option = [...el.options].find((one) => tidy(one.text) === wanted || one.value === wanted) ?? [...el.options].find((one) => wanted && tidy(one.text).includes(wanted));
      if (!option || option.disabled) throw new Error(`${called(item)}里选不了“${clip(wanted, 30)}”`);
      el.focus();
      if (el.multiple) option.selected = !option.selected;
      else el.value = option.value;
      option.selected = true;
      for (const type of ["input", "change"]) el.dispatchEvent(new Event(type, { bubbles: true }));
      return { called: called(item) };
    },
    /** 滚动：到某个东西那里，或者往上、往下一屏，到头、到底。 */
    scroll(on, way) {
      if (on) {
        const item = find(on);
        item.el.scrollIntoView({ block: "center", behavior: "instant" });
        return { called: called(item) };
      }
      const to = { top: 0, bottom: document.documentElement.scrollHeight, up: scrollY - innerHeight * 0.9, down: scrollY + innerHeight * 0.9 }[way];
      if (to === undefined) throw new Error("text 写 down、up、top、bottom 中的一个");
      scrollTo({ top: to, behavior: "instant" });
      return { called: "" };
    },
    /** 先把光标放到那里，再按键。 */
    hold(on) {
      const item = find(on);
      if (item.kind === "select") throw new Error("这是下拉框，用 choose 选");
      item.el.focus();
      return { called: called(item) };
    },
  };
}

/**
 * 换掉几样会打扰用户、或者会让网页停在那里等人的东西，并记下来告诉 AI。每个网页打开时最先运行。
 * 这里只是让网页照常能用；真正的弹窗已经被 looker.js 里的规则禁掉了，绕开这里也弹不出来。
 */
export function tame(channel) {
  const say = globalThis[channel];
  delete globalThis[channel];
  const tell = (kind, text = "") => { try { say(JSON.stringify([kind, String(text).slice(0, 200)])); } catch { /* 网页正在关 */ } };
  const put = (owner, name, value) => { if (owner) Object.defineProperty(owner, name, { value, writable: true, configurable: true }); };
  put(globalThis, "alert", (text) => tell("alert", text));
  put(globalThis, "confirm", (text) => { tell("confirm", text); return true; });
  put(globalThis, "prompt", (text, usual = "") => { tell("prompt", text); return String(usual); });
  put(globalThis, "print", () => tell("print"));
  // 复制：不碰用户真正的剪贴板。
  let copied = "";
  const keep = (text) => { copied = String(text); tell("copy", copied); };
  const { execCommand } = Document.prototype;
  Object.defineProperty(Document.prototype, "execCommand", { value(name, ...rest) {
    if (!/^(copy|cut|paste)$/i.test(name)) return execCommand.call(this, name, ...rest);
    if (/paste/i.test(name)) return false;
    const { activeElement: box } = this;
    keep(box?.value?.slice(box.selectionStart, box.selectionEnd) || this.getSelection()?.toString() || "");
    return true;
  } });
  if (globalThis.Clipboard) {
    put(Clipboard.prototype, "writeText", async (text) => keep(text));
    put(Clipboard.prototype, "write", async (all) => keep(await [...all].find((one) => one.types.includes("text/plain"))?.getType("text/plain").then((blob) => blob.text()) ?? "（不是文字）"));
    put(Clipboard.prototype, "readText", async () => copied);
  }
}
