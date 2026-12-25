// 准备要发送的图片：缩小并统一转成 JPEG，省流量也省额度。
const MAX_EDGE = 1568; // 再大，模型看之前也会先缩小
export const MAX_IMAGES = 5;

/** 返回 data: 网址，既能直接显示，也能取出内容发送。 */
export async function prepareImage(file) {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, MAX_EDGE / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  const context = canvas.getContext("2d");
  context.fillStyle = "#fff"; // JPEG 没有透明，透明的地方垫成白色
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  return canvas.toDataURL("image/jpeg", 0.88);
}

export const base64Of = (dataUrl) => dataUrl.slice(dataUrl.indexOf(",") + 1);
export const imageFiles = (transfer) => [...(transfer?.files ?? [])].filter((file) => file.type.startsWith("image/"));
