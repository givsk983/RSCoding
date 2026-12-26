// 选型号和思考强度：聊天、讨论桌、派人动手都用它。
import { ask } from "/dialog.js";
import { el } from "/dom.js";
import t from "/strings.zh.js";
import { isOut, makerLabel, refreshUsage, showsUsage } from "/usage.js";

/** 每个型号上次选的强度。聊天、讨论、动手各记各的，place 就是在哪里用。 */
const keyOf = (place) => `jianshi.efforts.${place}`;

function savedEfforts(place) {
  try { return JSON.parse(localStorage.getItem(keyOf(place))) ?? {}; } catch { return {}; }
}

/** 这个型号上次选的强度，没选过就用“中”。 */
export function effortFor(model, place) {
  const saved = savedEfforts(place)[model.id];
  return model.efforts.includes(saved) ? saved : "medium";
}

export function saveEffort(place, id, effort) {
  localStorage.setItem(keyOf(place), JSON.stringify({ ...savedEfforts(place), [id]: effort }));
}

/** 在两个下拉框里选。models 是能选的型号；taken 返回已经被别的位子占了的编号；short 是地方小，强度只写一个字。 */
export function modelPicker({ models, place, id, onChange = () => {}, taken = () => [], short = false, nodes = [el("select"), el("select")] }) {
  const [model, effort] = nodes;
  model.setAttribute("aria-label", t.modelLabel);
  effort.setAttribute("aria-label", t.effortLabel);
  effort.title = t.effortHint;
  const groups = [];
  for (const provider of Object.keys(t.makers)) {
    const own = models.filter((one) => one.provider === provider);
    if (!own.length) continue;
    const group = el("optgroup");
    group.append(...own.map(({ id, name }) => new Option(name, id)));
    model.append(group);
    groups.push({ provider, group, own });
  }
  // 单子开着的时候改字会闪，等关了再写。
  const write = () => {
    if (model.matches(":open")) return;
    for (const { provider, group, own } of groups) {
      group.label = makerLabel(provider);
      own.forEach((one, i) => { group.children[i].text = isOut(one) ? `${one.name} · ${t.usage.out}` : one.name; });
    }
  };
  showsUsage(model, write);
  model.addEventListener("focus", () => refreshUsage());
  model.addEventListener("blur", write);
  const refresh = () => {
    const used = taken();
    for (const option of model.options) option.disabled = option.value !== current.id && used.includes(option.value);
  };

  let current;
  const set = (next) => {
    const found = models.find((one) => one.id === next) ?? models[0];
    current = { id: found.id, effort: effortFor(found, place) };
    model.value = found.id;
    const levels = el("optgroup");
    levels.label = t.effortLabel;
    levels.append(...found.efforts.map((level) => new Option(short ? t.efforts[level] : t.effortFull(t.efforts[level]), level)));
    effort.replaceChildren(levels);
    effort.value = current.effort;
  };
  model.addEventListener("change", async () => {
    write();
    const { extra, name } = models.find((one) => one.id === model.value);
    const chosen = model.value;
    model.value = current.id; // 等用户同意了再换
    if (extra && !await ask(t.extraConfirm(name), t.sure)) return;
    set(chosen);
    onChange(current);
  });
  effort.addEventListener("change", () => {
    current = { ...current, effort: effort.value };
    saveEffort(place, current.id, current.effort);
    onChange(current);
  });
  set(id);
  return { nodes, set, refresh, get value() { return current; } };
}
