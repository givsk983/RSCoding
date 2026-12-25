// 把模型回答里的 Markdown 转成网页。先把所有内容转义，再加标签，避免回答里的代码被执行。
const escapeHtml = (text) =>
  text.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

function inline(text) {
  const codes = [];
  return escapeHtml(text.replaceAll("\u0000", ""))
    .replace(/(`+)(.+?)\1/g, (_, ticks, code) => `\u0000${codes.push(code.trim()) - 1}\u0000`)
    .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>')
    .replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>")
    .replace(/(^|[^*\w])\*([^*\s](?:[^*]*[^*\s])?)\*(?![*\w])/g, "$1<em>$2</em>")
    .replace(/~~(.+?)~~/g, "<del>$1</del>")
    .replace(/\u0000(\d+)\u0000/g, (_, i) => `<code>${codes[i]}</code>`);
}

const LIST = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/;
const FENCE = /^\s*(`{3,}|~{3,})\s*([\w+#.-]*).*$/;
const TABLE_RULE = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;
const cells = (line) => line.trim().replace(/^\||\|$/g, "").split("|").map((cell) => inline(cell.trim()));
const indentOf = (line) => line.match(/^\s*/)[0].length;

function list(lines, start) {
  const [, baseIndent, marker] = lines[start].match(LIST);
  const ordered = /\d/.test(marker);
  const items = [];
  let i = start;
  while (i < lines.length) {
    const match = lines[i].match(LIST);
    if (!match || match[1].length !== baseIndent.length || /\d/.test(match[2]) !== ordered) break;
    const body = [match[3]];
    const contentIndent = baseIndent.length + match[2].length + 1;
    i++;
    while (i < lines.length) {
      const blank = !lines[i].trim();
      const next = blank ? lines[i + 1] : lines[i];
      if (next === undefined || !next.trim() || indentOf(next) <= baseIndent.length) break;
      body.push(lines[i].slice(Math.min(indentOf(lines[i]), contentIndent)));
      i++;
    }
    items.push(`<li>${blocks(body, true)}</li>`);
    // 条目之间隔一个空行，仍算同一个列表。
    const after = !lines[i]?.trim() && lines[i + 1]?.match(LIST);
    if (after && after[1].length === baseIndent.length && /\d/.test(after[2]) === ordered) i++;
  }
  const first = ordered && parseInt(marker, 10) !== 1 ? ` start="${parseInt(marker, 10)}"` : "";
  return [ordered ? `<ol${first}>${items.join("")}</ol>` : `<ul>${items.join("")}</ul>`, i];
}

function blocks(lines, tight = false) {
  const out = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    const fence = line.match(FENCE);
    if (!line.trim()) {
      i++;
    } else if (fence) {
      const code = [];
      i++;
      while (i < lines.length && !lines[i].trim().startsWith(fence[1])) code.push(lines[i++]);
      i++;
      out.push(`<pre><code>${escapeHtml(code.join("\n"))}</code></pre>`);
    } else if (/^#{1,6}\s/.test(line)) {
      const level = Math.min(line.match(/^#+/)[0].length + 1, 6);
      out.push(`<h${level}>${inline(line.replace(/^#+\s+|\s+#+$/g, ""))}</h${level}>`);
      i++;
    } else if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) {
      out.push("<hr>");
      i++;
    } else if (/^\s*>/.test(line)) {
      const quote = [];
      while (i < lines.length && /^\s*>/.test(lines[i])) quote.push(lines[i++].replace(/^\s*>\s?/, ""));
      out.push(`<blockquote>${blocks(quote)}</blockquote>`);
    } else if (LIST.test(line)) {
      const [html, next] = list(lines, i);
      out.push(html);
      i = next;
    } else if (line.includes("|") && TABLE_RULE.test(lines[i + 1] ?? "") && lines[i + 1].includes("-")) {
      const head = cells(line);
      const rows = [];
      i += 2;
      while (i < lines.length && lines[i].includes("|")) rows.push(cells(lines[i++]));
      const row = (values, tag) => `<tr>${head.map((_, c) => `<${tag}>${values[c] ?? ""}</${tag}>`).join("")}</tr>`;
      out.push(`<div class="table"><table><thead>${row(head, "th")}</thead><tbody>${rows.map((r) => row(r, "td")).join("")}</tbody></table></div>`);
    } else {
      const text = [line];
      i++;
      while (i < lines.length && lines[i].trim() && !FENCE.test(lines[i]) && !LIST.test(lines[i])
        && !/^(#{1,6}\s|\s*>)/.test(lines[i]) && !TABLE_RULE.test(lines[i + 1] ?? "")) text.push(lines[i++]);
      const html = text.map(inline).join("<br>");
      out.push(tight ? html : `<p>${html}</p>`);
    }
  }
  return out.join("");
}

export const renderMarkdown = (text) => blocks(text.replace(/\r\n?/g, "\n").replaceAll("\t", "    ").split("\n"));
