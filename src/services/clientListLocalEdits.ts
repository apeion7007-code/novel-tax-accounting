/**
 * 직원이 이 PC에서 직접 바꾼 고객(상태 변경·담당자 변경·신규 등록·삭제)을 기록해 두고,
 * 그보다 먼저 받아 둔 오래된 서버 목록(캐시·백그라운드 전체 재동기화)이 화면을 덮어쓰지 않도록 보호합니다.
 *
 * - 기록은 IndexedDB에도 저장되어, 새로고침 직후 캐시 목록을 띄울 때도 바뀐 값이 바로 보입니다.
 * - 수정 시각보다 충분히(KEEP_AFTER_EDIT_MS) 나중에 시작된 서버 조회 결과가 오면,
 *   그 결과에는 수정 내용이 이미 들어 있으므로 기록을 지우고 서버 값을 그대로 씁니다.
 */
import { readCacheEntry, writeCacheEntry } from './clientListCache';

const EDITS_KEY = 'localEdits';
// 저장 요청이 서버에 반영되기까지의 지연(느린 서버)을 감안한 여유 시간
const KEEP_AFTER_EDIT_MS = 10 * 60 * 1000;

type WithId = { id: number };

interface LocalEdit {
  item: WithId | null; // null = 이 PC에서 삭제한 고객
  at: number;          // 수정 시각 (ms)
}

let edits = new Map<number, LocalEdit>();
let persistChain: Promise<void> = Promise.resolve();

function persist() {
  const snapshot = Array.from(edits.entries());
  persistChain = persistChain.then(() => writeCacheEntry(EDITS_KEY, snapshot));
}

/** 로그인 후 목록을 불러오기 전에, 이전에 저장해 둔 수정 기록을 읽어 옴 */
export async function loadLocalEdits(): Promise<void> {
  const saved = await readCacheEntry<[number, LocalEdit][]>(EDITS_KEY);
  if (!Array.isArray(saved)) return;
  const merged = new Map<number, LocalEdit>(saved);
  edits.forEach((edit, id) => merged.set(id, edit)); // 읽는 사이에 생긴 수정이 우선
  edits = merged;
}

/** 로그아웃 시 수정 기록 초기화 (IndexedDB 쪽은 clearClientListCache가 함께 삭제) */
export function clearLocalEdits(): void {
  edits = new Map();
}

/** 화면 목록이 직원 조작으로 바뀔 때 호출: 바뀐/추가된 고객과 삭제된 고객을 기록 */
export function recordLocalChanges<T extends WithId>(prev: T[], next: T[]): void {
  if (prev === next) return;
  const now = Date.now();
  const prevById = new Map(prev.map(c => [c.id, c]));
  const nextIds = new Set<number>();
  let changed = false;

  for (const c of next) {
    nextIds.add(c.id);
    if (prevById.get(c.id) !== c) {
      edits.set(c.id, { item: c, at: now });
      changed = true;
    }
  }
  for (const c of prev) {
    if (!nextIds.has(c.id)) {
      edits.set(c.id, { item: null, at: now });
      changed = true;
    }
  }
  if (changed) persist();
}

/**
 * 서버/캐시에서 받은 목록에 이 PC의 수정 기록을 덮어씌움.
 * @param snapshotAt 받은 목록의 조회 시작 시각 (이보다 나중의 수정은 목록에 빠져 있을 수 있음)
 */
export function applyLocalEdits<T extends WithId>(incoming: T[], snapshotAt: number): T[] {
  if (edits.size === 0) return incoming;

  const active = new Map<number, LocalEdit>();
  let pruned = false;
  edits.forEach((edit, id) => {
    if (snapshotAt - edit.at > KEEP_AFTER_EDIT_MS) {
      edits.delete(id); // 수정 내용이 이미 반영된 최신 목록 → 기록 불필요
      pruned = true;
    } else {
      active.set(id, edit);
    }
  });
  if (pruned) persist();
  if (active.size === 0) return incoming;

  const seen = new Set<number>();
  const result: T[] = [];
  for (const c of incoming) {
    const edit = active.get(c.id);
    if (!edit) {
      result.push(c);
      continue;
    }
    seen.add(c.id);
    if (edit.item) result.push(edit.item as T); // 삭제 기록이면 목록에서 제외
  }

  // 받은 목록에 아직 없는 신규 등록 고객은 맨 앞에 추가
  const added: T[] = [];
  active.forEach((edit, id) => {
    if (edit.item && !seen.has(id)) added.push(edit.item as T);
  });
  return added.length > 0 ? [...added, ...result] : result;
}
