// 讨论时更正已有的点子：改名字和说明、换位置、把两条并成一条。
// 谁能改什么：还等着用户定的，AI 的话就能改；用户定过状态的，只有用户自己的话能改；已经派给后面 AI 的，谁的话都不改。
// 每处更正都记下前后的样子，显示在那句话下面，用户能改回去。
import {
  addIdeaEdit, type BoardMessage, type Idea, type IdeaEdit, type IdeaShape, ideaShape, listIdeaEdits, listIdeas, listJobs, markEditUndone,
  moveIdea, reshapeIdea, setIdeaStatus, transaction,
} from "./db.ts";
import { ProviderError } from "./providers/types.ts";

/** 小模型给的一处更正，已经换成数据库里的编号，并核对过长短。 */
export interface Correction {
  id: string;
  text?: string;
  note?: string;
  /** 挪到哪一条下面。 */
  parent?: string;
  /** 并进哪一条。 */
  into?: string;
  message: BoardMessage;
}

/** 已经派给后面 AI 的点子。它们手上拿的是派出去时的内容，这里改了它们也不知道，所以不改。 */
export const handedOver = (boardId: string) => new Set(listJobs(boardId).map(({ idea_id }) => idea_id).filter((id) => id !== null));

/** id 是不是 top 自己，或者在它下面。 */
function isInside(ideas: Idea[], id: string, top: string): boolean {
  for (let at: string | null | undefined = id; at; at = ideas.find((idea) => idea.id === at)?.parent_id) if (at === top) return true;
  return false;
}

/** 按一处更正来改。不该改、改了也没变化的，返回 false。要放在 transaction 里调用。 */
export function correct(boardId: string, { id, text, note, parent, into, message }: Correction): boolean {
  const ideas = listIdeas(boardId);
  const idea = ideas.find((one) => one.id === id);
  const taken = handedOver(boardId);
  if (!idea || taken.has(id) || (message.model !== null && idea.status !== "idea")) return false;
  const before: IdeaShape = { text: idea.text, note: idea.note, parent_id: idea.parent_id, merged_into: null };

  if (into !== undefined) {
    const target = ideas.find((one) => one.id === into);
    if (!target || taken.has(into) || isInside(ideas, into, id)) return false;
    const moved = ideas.filter(({ parent_id }) => parent_id === id).map((child) => child.id);
    // 用户定了要做、以后做的，并进一条还没定的，那一条就跟着变成一样的，不能把用户的决定弄丢。
    const raised = target.status === "idea" && ["todo", "later", "doing"].includes(idea.status) ? idea.status : undefined;
    const after = { ...before, parent_id: null, merged_into: into };
    reshapeIdea(id, after);
    for (const child of moved) moveIdea(child, into);
    if (raised) setIdeaStatus(into, raised, idea.wait);
    addIdeaEdit(boardId, { idea_id: id, message_id: message.id, before, after: { ...after, moved, raised } });
    return true;
  }

  const canMove = parent !== undefined && ideas.some((one) => one.id === parent) && !isInside(ideas, parent, id);
  const after: IdeaShape = { ...before, text: text || idea.text, note: note || idea.note, parent_id: canMove ? parent : idea.parent_id };
  if (after.text === before.text && after.note === before.note && after.parent_id === before.parent_id) return false;
  reshapeIdea(id, after);
  addIdeaEdit(boardId, { idea_id: id, message_id: message.id, before, after });
  return true;
}

const FIELDS = ["text", "note", "parent_id", "merged_into"] as const;
const changed = ({ before, after }: IdeaEdit) => FIELDS.filter((field) => before[field] !== after[field]);

/** 改过的地方现在还是改后的样子，才能改回去；后来又变过的，改回去会冲掉后来的。 */
function canUndo(boardId: string, edit: IdeaEdit): boolean {
  const now = ideaShape(boardId, edit.idea_id);
  return !edit.undone && now !== undefined && changed(edit).every((field) => now[field] === edit.after[field]);
}

/** 页面要显示的更正。 */
export const editsState = (boardId: string) => listIdeaEdits(boardId).map((edit) => ({ ...edit, can_undo: canUndo(boardId, edit) }));

/** 用户点了“改回去”。 */
export function undoEdit(boardId: string, editId: string): void {
  const edit = listIdeaEdits(boardId).find(({ id }) => id === editId);
  if (!edit || !canUndo(boardId, edit)) throw new ProviderError("edit_changed");
  const { idea_id: id, before, after } = edit;
  transaction(() => {
    const ideas = listIdeas(boardId);
    const now = ideaShape(boardId, id)!;
    const next: IdeaShape = { ...now, ...Object.fromEntries(changed(edit).map((field) => [field, before[field]])) };
    // 原来的上一级可能已经删掉、并走，或者挪到了它自己下面，那就放到最上层。
    const home = next.parent_id;
    if (home !== null && (!ideas.some((idea) => idea.id === home) || isInside(ideas, home, id))) next.parent_id = null;
    reshapeIdea(id, next);
    for (const child of after.moved ?? []) {
      if (ideas.find((idea) => idea.id === child)?.parent_id === after.merged_into) moveIdea(child, id);
    }
    if (after.raised && ideas.find((idea) => idea.id === after.merged_into)?.status === after.raised) setIdeaStatus(after.merged_into!, "idea");
    markEditUndone(editId);
  });
}
