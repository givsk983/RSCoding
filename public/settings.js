// “设置”页面：三家账号接没接上、登录和退出，还有数据存在哪里。
import { errorText, openDialog } from "/dialog.js";
import { api, button, el } from "/dom.js";
import t from "/strings.zh.js";

const s = t.settings;
const page = document.getElementById("settings");

/** 设置里的一行：左边是名字和说明，右边是能点的。 */
export function settingRow(title, note, ...actions) {
  const row = el("div", "setting");
  const text = el("div", "setting-text");
  text.append(el("strong", "", title));
  for (const line of [note].flat().filter(Boolean)) text.append(typeof line === "string" ? el("p", "muted", line) : line);
  row.append(text, ...actions);
  return row;
}

/** app：{ state, signIn, signOut }，都由 app.js 给。 */
export function showSettings({ state, signIn, signOut }) {
  const has = (provider) => state.models.some((model) => model.provider === provider && model.available);
  const { signedIn, planEnabled } = state.chatgpt;

  const usage = el("a", "button", t.chatgpt.manage);
  usage.href = "https://chatgpt.com/settings/usage";
  usage.target = "_blank";
  usage.rel = "noopener noreferrer";
  const chatgpt = signedIn && planEnabled
    ? settingRow("ChatGPT", s.chatgpt.on, usage, button(t.chatgpt.signOut, signOut))
    : signedIn
      ? settingRow("ChatGPT", s.chatgpt.noPlan, button(s.signInAgain, signIn), button(t.chatgpt.signOut, signOut))
      : settingRow("ChatGPT", s.chatgpt.off, button(t.chatgpt.signIn, signIn));

  /** 一个开关。on 是现在开没开，save 把新的样子告诉后台、记下来。 */
  const toggle = (title, on, save) => {
    const label = el("label", "switch");
    const check = el("input");
    check.type = "checkbox";
    check.checked = on;
    check.setAttribute("aria-label", title);
    const word = el("span", "", on ? s.on : s.off);
    check.addEventListener("change", async () => {
      error.textContent = "";
      check.disabled = true;
      try {
        await save(check.checked);
        on = check.checked;
      } catch (failure) {
        error.textContent = errorText(failure);
      }
      check.checked = on;
      word.textContent = on ? s.on : s.off;
      check.disabled = false;
    });
    label.append(check, word);
    return label;
  };

  const error = el("p", "error");
  const open = button(s.openFolder, async () => {
    error.textContent = "";
    await api("/api/data/open", {}).catch((failure) => { error.textContent = errorText(failure); });
  });

  page.replaceChildren(
    el("h2", "", s.title),
    el("h3", "", s.accounts),
    el("p", "muted", s.accountsNote),
    settingRow("Claude", has("claude") ? s.claude.on : s.claude.off),
    chatgpt,
    settingRow("Gemini", has("gemini") ? s.gemini.on : s.gemini.off, ...(has("gemini") ? [] : [button(t.boards.connect.gemini, showGeminiHelp)])),
    el("h3", "", s.hands),
    settingRow(s.own, s.ownNote, toggle(s.own, state.claudeOwn, async (own) => {
      await api("/api/claude/hands", { own });
      state.claudeOwn = own;
    })),
    ...["chatgpt", "gemini"].map((provider) => {
      const { title, note } = s.online[provider];
      return settingRow(title, note, toggle(title, state.online[provider], async (on) => {
        await api("/api/online", { provider, on });
        state.online[provider] = on;
      }));
    }),
    settingRow(s.preview, s.previewNote, toggle(s.preview, state.previewOnline, async (on) => {
      await api("/api/preview/online", { on });
      state.previewOnline = on;
    })),
    el("h3", "", s.data),
    settingRow(s.where, [s.whereNote, el("code", "", state.dataDir)], open),
    error,
  );
}

export function showGeminiHelp() {
  const { gemini, close: closeLabel } = t.boards;
  const command = (text) => {
    const row = el("div", "command");
    const copy = button(t.copy, async () => {
      await navigator.clipboard.writeText(text);
      copy.textContent = t.copied;
    });
    row.append(el("code", "", text), copy);
    return row;
  };
  const steps = el("ol");
  for (const [text, line] of gemini.steps) {
    const item = el("li", "", text);
    if (line) item.append(command(line));
    steps.append(item);
  }
  const row = el("div", "row end");
  row.append(button(closeLabel, () => dialog.close(), "primary"));
  const dialog = openDialog(gemini.title, el("p", "muted", gemini.intro), steps, el("p", "muted", gemini.privacy), row);
}
