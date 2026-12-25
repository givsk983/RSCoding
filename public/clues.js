// “线索”页面：选由谁整理、手动整理、查看每条线索的依据。
import { ask } from "/dialog.js";
import { button, el, getJson, postJson } from "/dom.js";
import t from "/strings.zh.js";

const s = t.clues;
const page = document.getElementById("clues");
const formatDate = (iso) => new Date(iso).toLocaleDateString("zh-CN", { year: "numeric", month: "long", day: "numeric" });

let busy = false;
let openChat;
let refresh;

export async function showClues(openConversation) {
  openChat = openConversation;
  page.replaceChildren();
  await update(getJson("/api/clues"));
}

async function update(request) {
  try {
    render(await request);
  } catch (error) {
    page.querySelector(".error")?.remove();
    page.append(el("p", "error", t.errors[error.message] ?? t.errors.unknown));
  }
}

async function extract() {
  busy = true;
  const request = postJson("/api/clues/extract", {}).finally(() => { busy = false; });
  await update(getJson("/api/clues"));
  await update(request);
}

function render(data) {
  // 后台正在自动整理时，过几秒再看一次结果。
  clearTimeout(refresh);
  if (data.working && !busy) refresh = setTimeout(() => page.hidden || update(getJson("/api/clues")), 3000);

  // 重画时保留已经展开的线索。
  const opened = new Set([...page.querySelectorAll("details[open]")].map((node) => node.dataset.id));
  page.replaceChildren(
    el("h2", "", s.title),
    el("p", "muted", s.intro),
    settings(data),
    ...(data.error ? [el("p", "error", t.errors[data.error] ?? t.errors.unknown)] : []),
    ...(data.clues.length ? [el("p", "muted hint", s.hint)] : []),
    ...Object.keys(s.aspects).flatMap((aspect) => group(aspect, data.clues, opened)),
    ...(data.clues.length ? [] : [el("p", "muted none", data.extractor ? s.none : s.noneYet)]),
  );
}

function settings({ extractor, options, waiting, working }) {
  const box = el("div", "settings");
  const select = el("select");
  select.id = "extractor";
  select.append(new Option(s.off, ""), ...options.map(({ id, name, provider, available }) => {
    const option = new Option(available ? name : `${name}（${s.unavailable[provider]}）`, id);
    option.disabled = !available && id !== extractor;
    return option;
  }));
  select.value = extractor ?? "";
  select.disabled = busy || working;
  select.addEventListener("change", () =>
    update(postJson("/api/clues/settings", { extractor: select.value || null })));
  const label = el("label", "", s.extractor);
  label.htmlFor = select.id;

  const run = button(busy || working ? s.working : s.extract, extract, "primary");
  run.disabled = busy || working || !extractor || !waiting;

  const row = el("div", "row");
  row.append(label, select, run);
  const chosen = options.find(({ id }) => id === extractor);
  box.append(row, el("p", "muted", chosen ? s.privacy(t.companies[chosen.provider]) : s.privacyOff));
  if (chosen) box.append(el("p", "muted", waiting ? s.waiting(waiting) : s.upToDate));
  return box;
}

function group(aspect, clues, opened) {
  const mine = clues.filter((clue) => clue.aspect === aspect);
  if (!mine.length) return [];
  return [el("h3", "", s.aspects[aspect]), ...mine.map((clue) => {
    const node = el("details");
    node.dataset.id = clue.id;
    node.open = opened.has(clue.id);
    const days = new Set(clue.evidence.map(({ created_at }) => formatDate(created_at))).size;
    const summary = el("summary");
    summary.append(el("span", "text", clue.text), el("span", "muted", `${s.types[clue.type]} · ${s.days(days)}`));
    node.append(summary, ...clue.evidence.map(({ quote, created_at, conversation_id }) => {
      const item = el("div", "evidence");
      item.append(el("blockquote", "", quote), el("span", "muted", formatDate(created_at)),
        button(s.source, () => openChat(conversation_id), "link"));
      return item;
    }), button(s.remove, async () => {
      if (await ask(s.removeConfirm, t.remove)) update(postJson(`/api/clues/${clue.id}/delete`, {}));
    }, "link delete"));
    return node;
  })];
}
