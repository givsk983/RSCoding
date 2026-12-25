// 弹窗和表单，头脑风暴和“让 AI 动手”共用。
import { button, el } from "/dom.js";
import t from "/strings.zh.js";

const s = t.boards;

/** 把后台的错误变成一句话；有具体文件的，一起列出来。 */
export function errorText(error) {
  const text = t.errors[error.message] ?? t.errors.unknown;
  return error.files ? `${text}${error.files.join("、")}` : text;
}

export function field(label, input, hint) {
  const node = el("label", "field");
  node.append(el("span", "", label), input);
  if (hint) node.append(el("span", "muted", hint));
  return node;
}

export function textInput(value, max, rows, placeholder = "") {
  const node = el(rows ? "textarea" : "input");
  if (rows) node.rows = rows;
  else node.type = "text";
  node.value = value;
  node.maxLength = max;
  node.placeholder = placeholder;
  return node;
}

export function openDialog(title, ...content) {
  document.querySelector("dialog:not(.prompt)")?.remove();
  const dialog = el("dialog");
  dialog.append(el("h2", "", title), ...content);
  dialog.addEventListener("close", () => dialog.remove());
  document.body.append(dialog);
  dialog.showModal();
  return dialog;
}

/** 小窗口里说一句话，等用户点按钮。代替浏览器自带的 confirm 和 alert，它们在 app 里的按钮是英文。 */
function prompt(text, ...labels) {
  return new Promise((resolve) => {
    const dialog = el("dialog", "prompt");
    const answer = (value) => { dialog.remove(); resolve(value); };
    const row = el("div", "row end");
    row.append(...labels.map((label, i) => {
      const last = i === labels.length - 1;
      const node = button(label, () => answer(last), last ? "primary" : "");
      node.autofocus = last;
      return node;
    }));
    dialog.append(el("p", "", text), row);
    dialog.addEventListener("cancel", () => answer(false)); // 按了 Esc
    document.body.append(dialog);
    dialog.showModal();
  });
}

/** 问一句，返回用户是否同意。yes 是同意的按钮上写的字。 */
export const ask = (text, yes) => prompt(text, s.cancel, yes);
export const tell = (text) => prompt(text, t.gotIt);

/** 带确认按钮的弹窗：成功才关，出错时留着内容。 */
export function openForm(title, content, onSave, saveLabel = s.save) {
  const error = el("p", "error");
  const save = button(saveLabel, null, "primary");
  save.type = "submit";
  const row = el("div", "row end");
  row.append(button(s.cancel, () => dialog.close()), save);
  const form = el("form");
  form.append(...content, error, row);
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    save.disabled = true;
    try {
      await onSave();
      dialog.close();
    } catch (failure) {
      error.textContent = errorText(failure);
      save.disabled = false;
    }
  });
  const dialog = openDialog(title, form);
  return dialog;
}
