// 按钮下面弹出来的单子，和用它做的“选 AI”。选项目、看历史记录也用这个单子。
import { ask } from "/dialog.js";
import { box, button, el, icon } from "/dom.js";
import { effortFor, saveEffort } from "/models.js";
import t from "/strings.zh.js";
import { isOut, makerLabel, refreshUsage, showsUsage, usageOf, warningOf } from "/usage.js";

let opened; // 现在开着的单子和它的按钮，同时只开一个

export const closeMenu = () => opened?.node.hidePopover();

/** 单子贴着按钮，上面和下面哪边宽就放哪边，不超出窗口。 */
function place(node, anchor) {
  const { left, right, top, bottom } = anchor.getBoundingClientRect();
  const [above, below] = [top - 16, innerHeight - bottom - 16];
  const up = below < Math.min(node.scrollHeight, 340) && above > below;
  node.style.maxHeight = `${Math.max(up ? above : below, 120)}px`;
  const { offsetWidth: width } = node;
  // 按钮在右半边的，单子和它右边对齐。
  const start = (left + right) / 2 > innerWidth / 2 ? right - width : left;
  node.style.left = `${Math.max(8, Math.min(start, innerWidth - width - 8))}px`;
  // 往上弹的，里面的内容变多了也往上长，不盖住按钮。
  Object.assign(node.style, up ? { bottom: `${innerHeight - top + 8}px` } : { top: `${bottom + 8}px` });
}

/** 点了 anchor 就弹出单子。build(close) 每次现做里面的内容，label 是单子的名字。 */
export function openMenuFrom(anchor, label, build) {
  anchor.setAttribute("aria-haspopup", "true");
  anchor.setAttribute("aria-expanded", "false");
  let wasOpen = false;
  anchor.addEventListener("pointerdown", () => { wasOpen = opened?.anchor === anchor; });
  const open = () => {
    // 开着时再点一下按钮，是要关掉：单子自己已经关了，不要又打开。
    if (wasOpen) return void (wasOpen = false);
    closeMenu();
    const node = el("div", "menu");
    node.popover = "auto";
    node.setAttribute("role", "group");
    node.setAttribute("aria-label", label);
    node.append(...build(() => { closeMenu(); anchor.focus(); }));
    node.addEventListener("toggle", ({ newState }) => {
      if (newState !== "closed") return;
      if (opened?.node === node) opened = undefined;
      anchor.setAttribute("aria-expanded", "false");
      node.remove();
    });
    node.addEventListener("keydown", (event) => {
      const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
      if (!step) return;
      event.preventDefault();
      const all = [...node.querySelectorAll("button:not(:disabled)")];
      all.at((all.indexOf(document.activeElement) + step) % all.length)?.focus();
    });
    document.body.append(node);
    opened = { node, anchor };
    anchor.setAttribute("aria-expanded", "true");
    node.showPopover();
    place(node, anchor);
    (node.querySelector("[aria-current]") ?? node.querySelector("button"))?.focus({ preventScroll: true });
    node.querySelector("[aria-current]")?.scrollIntoView({ block: "nearest" });
  };
  anchor.addEventListener("click", open);
  return open;
}
addEventListener("resize", closeMenu);

/** 单子里的一行。 */
export function menuRow(text, onClick, { mark, current = false } = {}) {
  const row = button("", onClick, "menu-row");
  row.append(...(mark ? [mark] : []), el("span", "text", text), ...(current ? [icon("check")] : []));
  if (current) row.setAttribute("aria-current", "true");
  return row;
}

/** 输入框里能点开单子的小按钮。write(...内容) 换掉上面写的。 */
export function pickButton(label) {
  const node = button("", () => {}, "pick");
  return { node, write: (...content) => { node.replaceChildren(...content, icon("down")); node.title = label; } };
}

const dotOf = (provider) => el("i", `mark from-${provider}`);

/**
 * 选 AI：按家列出型号，下面选思考强度。value 是 { model, effort }，直接发给后台。
 * workers() 是现在能用的；name(id) 是型号的名字，已经用不了的也写得出来；foot() 是单子最下面的话。
 */
export function workerPick({ workers, name, value, onChange, foot = () => [] }) {
  let current = value;
  const pick = pickButton(t.worker.label);
  const draw = () => {
    const found = workers().find(({ id }) => id === current.model);
    const effort = found && current.effort !== "medium" ? ` · ${t.efforts[current.effort]}` : "";
    const warning = found ? warningOf(found) : [];
    pick.write(...(found ? [dotOf(found.provider)] : []), el("span", "text", name(current.model) + effort), ...warning);
    pick.node.setAttribute("aria-label", `${t.worker.label}：${name(current.model)}${effort}${warning[0]?.textContent ?? ""}`);
  };
  const set = (next) => { current = next; draw(); };
  const choose = async (model, close) => {
    close();
    if (model.extra && model.id !== current.model && !await ask(t.extraConfirm(model.name), t.sure)) return;
    set({ model: model.id, effort: effortFor(model, "work") });
    onChange(current);
  };
  openMenuFrom(pick.node, t.worker.label, (close) => {
    refreshUsage();
    const all = workers();
    const found = all.find(({ id }) => id === current.model);
    const groups = Object.keys(t.makers).map((provider) => all.filter((one) => one.provider === provider)).filter((own) => own.length);
    const levels = found?.efforts.map((level) => {
      const one = button(t.efforts[level], () => {
        saveEffort("work", current.model, level);
        close();
        set({ ...current, effort: level });
        onChange(current);
      });
      one.setAttribute("aria-pressed", String(level === current.effort));
      return one;
    });
    return [
      ...groups.map((own) => {
        const [{ provider }] = own;
        const head = el("p");
        const rows = own.map((model) => menuRow(model.name, () => choose(model, close), { mark: dotOf(provider), current: model.id === current.model }));
        return showsUsage(box("menu-group", head, ...rows), () => {
          head.textContent = makerLabel(provider);
          head.dataset.level = usageOf(provider)?.level ?? "";
          rows.forEach((row, i) => row.classList.toggle("is-out", isOut(own[i])));
        });
      }),
      ...(levels ? [box("menu-group", Object.assign(el("p", "", t.effortLabel), { title: t.effortHint }), box("levels", ...levels))] : []),
      ...foot().map((words) => el("p", "menu-foot", words)),
    ];
  });
  showsUsage(pick.node, draw);
  return { node: pick.node, set, get value() { return current; } };
}
