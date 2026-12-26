import t from "/strings.zh.js";

export function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

export function button(text, onClick, className) {
  const node = el("button", className, text);
  node.type = "button";
  node.addEventListener("click", onClick);
  return node;
}

/** 线条图标，16×16 的格子。 */
const ICONS = {
  pen: "M8.5 3H4a1.5 1.5 0 0 0-1.5 1.5V12A1.5 1.5 0 0 0 4 13.5h7.5A1.5 1.5 0 0 0 13 12V7.5M12.3 1.9a1.3 1.3 0 0 1 1.8 1.8L8.5 9.3 6 10l.7-2.5z",
  fold: "M2 4.5A1.5 1.5 0 0 1 3.5 3h2.7l1.5 1.7h4.8A1.5 1.5 0 0 1 14 6.2v5.3a1.5 1.5 0 0 1-1.5 1.5h-9A1.5 1.5 0 0 1 2 11.5z",
  chat: "M13.5 7.7a5.5 5.2 0 0 1-8 4.6L2.5 13l.8-2.7a5.2 5.2 0 1 1 10.2-2.6z",
  person: "M5.3 5.5a2.7 2.7 0 1 0 5.4 0a2.7 2.7 0 1 0-5.4 0M3 13.5c.5-2.7 2.5-4 5-4s4.5 1.3 5 4",
  sliders: "M2 5h6M11.5 5H14M2 11h2.5M8 11h6M8 5a1.7 1.7 0 1 0 3.4 0a1.7 1.7 0 1 0-3.4 0M4.5 11a1.7 1.7 0 1 0 3.4 0a1.7 1.7 0 1 0-3.4 0",
  plus: "M8 3v10M3 8h10",
  down: "m4 6 4 4 4-4",
  up: "M8 13V3M3.5 7.5 8 3l4.5 4.5",
  back: "M10 3.5 5.5 8l4.5 4.5",
  side: "M4 3h8a2 2 0 0 1 2 2v6a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2zM10 3v10",
  outside: "M9.5 2.5h4v4M6.5 13.5h-4v-4M13.5 2.5 9 7M2.5 13.5 7 9",
  phone: "M6.2 1.8h3.6a1.7 1.7 0 0 1 1.7 1.7v9a1.7 1.7 0 0 1-1.7 1.7H6.2a1.7 1.7 0 0 1-1.7-1.7v-9a1.7 1.7 0 0 1 1.7-1.7zM7.3 12h1.4",
  again: "M13 8a5 5 0 1 1-1.5-3.6M13 2.5V5h-2.5",
  stop: "M6 4.5h4A1.5 1.5 0 0 1 11.5 6v4a1.5 1.5 0 0 1-1.5 1.5H6A1.5 1.5 0 0 1 4.5 10V6A1.5 1.5 0 0 1 6 4.5z",
  clock: "M2.5 8a5.5 5.5 0 1 0 11 0a5.5 5.5 0 1 0-11 0M8 5v3.2l2.1 1.3",
  check: "m3.5 8.5 3 3 6-7",
  close: "m4 4 8 8M12 4l-8 8",
};

export function icon(name) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.setAttribute("aria-hidden", "true");
  svg.classList.add("icon", `icon-${name}`);
  const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  path.setAttribute("d", ICONS[name]);
  svg.append(path);
  return svg;
}

/** 装着几样东西的一块。 */
export function box(className, ...nodes) {
  const node = el("div", className);
  node.append(...nodes);
  return node;
}

/** 只有图标的小按钮，label 是给读屏软件和鼠标停上去时看的。 */
export function iconButton(name, label, onClick, className = "") {
  const node = button("", onClick, `tool ${className}`.trim());
  setIcon(node, name, label);
  return node;
}

/** 只有图标的按钮：换图标和给读屏软件听的名字。 */
export function setIcon(node, name, label) {
  if (node.dataset.icon !== name) node.replaceChildren(icon(name));
  node.dataset.icon = name;
  node.title = label;
  node.setAttribute("aria-label", label);
}

/** 请求后台。出错时抛出的 message 是错误代码，对应 strings 里的 errors。 */
export async function api(path, body, signal) {
  const options = !body ? { signal } : {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  };
  let response;
  try {
    response = await fetch(path, options);
  } catch {
    throw new Error("offline");
  }
  if (!response.ok) {
    const { error, files } = await response.json().catch(() => ({}));
    throw Object.assign(new Error(error ?? "unknown"), { files });
  }
  return response;
}

export const getJson = async (path) => (await api(path)).json();
export const postJson = async (path, body) => (await api(path, body)).json();

/** 后台一行发一个 JSON，逐个取出来。 */
export async function* readEvents(stream) {
  const reader = stream.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) return;
      buffer += value;
      const lines = buffer.split("\n");
      buffer = lines.pop();
      for (const line of lines) yield JSON.parse(line);
    }
  } finally {
    reader.cancel().catch(() => {}); // 中途不看了，就断开连接
  }
}

/** 例如“12月25日 14:03”。 */
export const shortTime = (iso) =>
  new Date(iso).toLocaleString("zh-CN", { month: "long", day: "numeric", hour: "2-digit", minute: "2-digit" });

/** 过了多久，写得短一点，例如“3 小时”。 */
export function ago(iso) {
  const minutes = Math.max(0, Math.floor((Date.now() - new Date(iso)) / 60_000));
  if (minutes < 60) return t.ago.minutes(minutes);
  if (minutes < 24 * 60) return t.ago.hours(Math.floor(minutes / 60));
  const day = (date) => new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
  const days = Math.round((day(new Date()) - day(new Date(iso))) / 86_400_000);
  return days < 7 ? t.ago.days(days) : new Date(iso).toLocaleDateString("zh-CN", { month: "long", day: "numeric" });
}

/** 输入框跟着内容长高。 */
export function fit(input) {
  input.style.height = "auto";
  input.style.height = `${input.scrollHeight}px`;
}

/** 按的是“发出去”的回车。用输入法选字时按回车不算（keyCode 229 是 Safari 的情况）。 */
export const isSendKey = (event) => event.key === "Enter" && !event.shiftKey && !event.isComposing && event.keyCode !== 229;
