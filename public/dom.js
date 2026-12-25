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

/** 线条图标，24×24 的格子。 */
const ICONS = {
  pen: "M6 18l.8-3.4 8.8-8.8 2.6 2.6-8.8 8.8zM13.5 19.5H19",
  plus: "M12 5.5v13M5.5 12h13",
  person: "M8.2 8.2a3.8 3.8 0 1 0 7.6 0a3.8 3.8 0 1 0-7.6 0M5 19.5c.7-3.4 3.4-5.2 7-5.2s6.3 1.8 7 5.2",
  sliders: "M4.5 8h8M17 8h2.5M4.5 16H7M11.5 16h8M12.5 8a2.2 2.2 0 1 0 4.4 0a2.2 2.2 0 1 0-4.4 0M7 16a2.2 2.2 0 1 0 4.4 0a2.2 2.2 0 1 0-4.4 0",
  image: "M4.5 6.5a1.5 1.5 0 0 1 1.5-1.5h12a1.5 1.5 0 0 1 1.5 1.5v11a1.5 1.5 0 0 1-1.5 1.5H6a1.5 1.5 0 0 1-1.5-1.5zM4.8 16l4.2-4.2 3.5 3.5 2.5-2.5 4.2 4.2",
  up: "M12 18.5v-13M6.5 11L12 5.5 17.5 11",
  stop: "M8 8h8v8H8z",
};

export function icon(name) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  svg.classList.add("icon");
  const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  path.setAttribute("d", ICONS[name]);
  svg.append(path);
  return svg;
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
