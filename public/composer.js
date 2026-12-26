// 输入框：写字、加图片、发送和停下。“新的一件事”和每件事的对话共用。
import { box, el, fit, iconButton, isSendKey, setIcon } from "/dom.js";
import { textInput } from "/dialog.js";
import { base64Of, draftNodes, imageFiles, MAX_IMAGES, pastedImages, prepareImage } from "/images.js";
import t from "/strings.zh.js";

/**
 * draft 是写了一半的 { text, images }，由外面留着，换到别的页面再回来还在。left、right 是输入框里另外的按钮。
 * onSend({ text, images }) 返回发出去了没有；没发出去的，内容放回来。
 */
export function openComposer({ draft, left = [], right = [], onSend, onStop, onEdit = () => {} }) {
  let now = { placeholder: "", sendLabel: t.send, running: false, mayBeEmpty: false, noPictures: "", trouble: "" };
  let fault = "";      // 图没加成的原因
  let sending = false;

  const problem = el("p", "error notice");
  problem.setAttribute("role", "status");
  const pictures = el("div", "drafts");
  const input = textInput(draft.text, 10000, 1);
  const file = el("input");
  Object.assign(file, { type: "file", accept: "image/*", multiple: true, hidden: true });
  const add = iconButton("plus", t.attach, () => file.click(), "attach");
  const stop = iconButton("stop", t.stopWork, async () => {
    stop.disabled = true;
    await onStop();
    stop.disabled = false;
  }, "stop");
  const send = el("button", "send");
  send.type = "submit";
  const form = el("form", "box");
  form.append(pictures, input, box("tools", add, file, ...left, el("span", "gap"), ...right, stop, send));
  const note = el("p", "note");
  const node = box("dock", problem, form, note);

  const isEmpty = () => !draft.text.trim() && !draft.images.length;

  function draw() {
    input.placeholder = now.placeholder;
    input.setAttribute("aria-label", now.placeholder);
    problem.textContent = [fault, now.trouble].filter(Boolean).join(" ");
    // 在做的时候，没写字就只有“停下”；写了字，旁边多一个“插话”。
    stop.hidden = !now.running;
    stop.classList.toggle("quiet", !isEmpty());
    send.hidden = now.running && isEmpty();
    send.disabled = sending || (isEmpty() && !now.mayBeEmpty);
    setIcon(send, "up", isEmpty() && now.mayBeEmpty ? now.emptyLabel : now.sendLabel);
    add.disabled = Boolean(now.noPictures);
    add.title = now.noPictures || t.attach;
  }

  function drawPictures() {
    pictures.hidden = !draft.images.length;
    pictures.replaceChildren(...draftNodes(draft.images, (i) => { draft.images.splice(i, 1); drawPictures(); }));
    draw();
  }

  function fill(text, images) {
    Object.assign(draft, { text, images });
    input.value = text;
    fit(input);
    drawPictures();
  }

  async function attach(images) {
    if (!images.length) return;
    fault = now.noPictures;
    if (!fault) {
      for (const image of images) {
        if (draft.images.length >= MAX_IMAGES) {
          fault = t.tooManyImages(MAX_IMAGES);
          break;
        }
        try {
          draft.images.push(await prepareImage(image));
        } catch {
          fault = t.errors.bad_image;
        }
      }
    }
    drawPictures();
    input.focus();
  }

  async function submit() {
    if (send.disabled) return;
    const { text, images } = draft;
    fault = "";
    sending = true;
    fill("", []);
    const done = await onSend({ text, images: images.map(base64Of) });
    sending = false;
    // 没发出去：把内容放回输入框，免得白写。等的时候又写了的，接在后面。
    if (!done) Object.assign(draft, { text: [text, draft.text].filter(Boolean).join("\n"), images: [...images, ...draft.images] });
    if (node.isConnected) fill(draft.text, draft.images);
  }

  input.addEventListener("input", () => { draft.text = input.value; fit(input); draw(); onEdit(); });
  input.addEventListener("keydown", (event) => {
    if (!isSendKey(event)) return;
    event.preventDefault();
    if (!isEmpty()) submit(); // 空着按回车不算“接着做”，免得误触
  });
  input.addEventListener("paste", (event) => {
    const images = pastedImages(event);
    if (!images.length) return;
    event.preventDefault();
    attach(images);
  });
  file.addEventListener("change", async () => {
    await attach([...file.files]);
    file.value = "";
  });
  form.addEventListener("submit", (event) => { event.preventDefault(); submit(); });
  drawPictures();

  return {
    node, input, note, fill,
    /** 换掉其中几样：placeholder、sendLabel、emptyLabel、running、mayBeEmpty、noPictures（不能加图的原因）、trouble（写在上面的报错）。 */
    update(next) {
      // 换了 AI、又做了一次之后，刚才图没加成的原因就不算数了。
      if ("at" in next && next.at !== now.at) fault = "";
      now = { ...now, ...next };
      draw();
    },
    /** 拖进来的图，拖到这一页哪里都算。 */
    drop: (event) => attach(imageFiles(event.dataTransfer)),
    fit: () => fit(input),
  };
}
