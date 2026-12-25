// 把一场头脑风暴的变化推给正在看它的页面。
type Listener = (event: object) => void;
const listeners = new Map<string, Set<Listener>>();

export const emit = (boardId: string, event: object) => listeners.get(boardId)?.forEach((listener) => listener(event));

/** 开始接收，返回取消接收的函数。 */
export function watch(boardId: string, listener: Listener): () => void {
  const mine = listeners.get(boardId) ?? new Set();
  listeners.set(boardId, mine.add(listener));
  return () => {
    mine.delete(listener);
    if (!mine.size) listeners.delete(boardId);
  };
}
