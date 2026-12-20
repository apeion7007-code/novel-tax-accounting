import { supabase } from '../utils/supabaseClient';
import {
  CLIENT_LIST_COLUMNS,
  CLIENT_LIST_PAGE_SIZE,
  fetchClientTotalCount,
  loadClientListProgressively
} from './clientListLoader';
import { readClientListCache, writeClientListCache } from './clientListCache';

const DELTA_OVERLAP_MS = 60 * 60 * 1000;          // 직원 PC 간 시계 오차 대비, 직전 동기화 1시간 전부터 다시 조회
const FULL_RESYNC_INTERVAL_MS = 6 * 60 * 60 * 1000; // 삭제된 고객 반영 등을 위해 6시간마다 전체 재동기화
const FLUSH_INTERVAL_MS = 500;

export interface ClientListSyncResult {
  missingCount: number;   // 끝내 불러오지 못한 고객 수 (0이면 정상)
  deltaFailed: boolean;   // 캐시 표시 후 변경분 조회에 실패했는지
}

/** 직전 동기화 이후 생성·수정된 고객만 조회 */
async function fetchChangedClients(sinceMs: number): Promise<any[]> {
  const since = new Date(sinceMs - DELTA_OVERLAP_MS).toISOString();
  const changed: any[] = [];
  for (let from = 0; ; from += CLIENT_LIST_PAGE_SIZE) {
    const { data, error } = await supabase
      .from('Client')
      .select(CLIENT_LIST_COLUMNS)
      .or(`updatedAt.gte.${since},createdAt.gte.${since}`)
      .order('id', { ascending: true })
      .range(from, from + CLIENT_LIST_PAGE_SIZE - 1);
    if (error) throw error;
    const rows = (data || []) as any[];
    changed.push(...rows);
    if (rows.length < CLIENT_LIST_PAGE_SIZE) return changed;
  }
}

/** 캐시 목록에 변경분을 id 기준으로 덮어쓰고, 최신 등록순으로 정렬 */
function mergeRows(base: any[], changed: any[]): any[] {
  const byId = new Map(base.map(r => [r.id, r]));
  changed.forEach(r => byId.set(r.id, r));
  const cmp = (x: string, y: string) => (x < y ? -1 : x > y ? 1 : 0);
  return Array.from(byId.values()).sort((a, b) =>
    cmp(String(b.createdAt || ''), String(a.createdAt || '')) || cmp(String(a.id), String(b.id))
  );
}

/** 서버에서 전체 목록을 받아 캐시에 저장. onProgress가 있으면 페이지 도착마다 중간 결과 전달 */
async function fullSync(
  isCancelled: () => boolean,
  onProgress?: (rows: any[], snapshotAt: number) => void
): Promise<{ rows: any[]; missingCount: number; startedAt: number }> {
  const startedAt = Date.now();
  const pages: any[][] = [];
  let flushTimer: ReturnType<typeof setTimeout> | null = null;
  const flush = () => {
    flushTimer = null;
    if (onProgress && !isCancelled()) onProgress(pages.flat(), startedAt);
  };

  const result = await loadClientListProgressively((page, rows) => {
    pages[page] = rows;
    if (!onProgress) return;
    if (page === 0) flush();
    else if (!flushTimer) flushTimer = setTimeout(flush, FLUSH_INTERVAL_MS);
  }, isCancelled);
  if (flushTimer) clearTimeout(flushTimer);

  const rows = pages.flat();
  const missingCount = result.failedPages.length === 0
    ? 0
    : (result.total > result.loaded ? result.total - result.loaded : result.failedPages.length * CLIENT_LIST_PAGE_SIZE);

  // 일부라도 빠진 목록은 캐시에 저장하지 않음 (다음 접속 때 누락이 굳어지는 것 방지)
  if (missingCount === 0 && !isCancelled()) {
    await writeClientListCache({ columns: CLIENT_LIST_COLUMNS, rows, syncedAt: startedAt, fullSyncedAt: startedAt });
  }
  return { rows, missingCount, startedAt };
}

/**
 * 고객 목록 동기화.
 * - 캐시가 있으면: 즉시 캐시 표시 → 변경분만 받아 반영 → (건수 불일치·6시간 경과 시) 백그라운드 전체 재동기화
 * - 캐시가 없으면: 페이지 도착 순서대로 표시하며 전체 로드 후 캐시 저장
 * onRows의 snapshotAt: 그 목록을 서버에서 조회하기 시작한 시각. 이후에 직원이 바꾼 내용은
 * 목록에 빠져 있을 수 있으므로 화면 쪽에서 덮어쓰지 않도록 보호합니다 (clientListLocalEdits 참고).
 */
export async function syncClientList(
  onRows: (rows: any[], snapshotAt: number) => void,
  isCancelled: () => boolean = () => false
): Promise<ClientListSyncResult> {
  const emit = (rows: any[], snapshotAt: number) => {
    if (!isCancelled()) onRows(rows, snapshotAt);
  };

  const cached = await readClientListCache(CLIENT_LIST_COLUMNS);
  if (!cached) {
    const { rows, missingCount, startedAt } = await fullSync(isCancelled, emit);
    emit(rows, startedAt);
    return { missingCount, deltaFailed: false };
  }

  emit(cached.rows, cached.syncedAt);

  const startedAt = Date.now();
  try {
    const [changed, total] = await Promise.all([fetchChangedClients(cached.syncedAt), fetchClientTotalCount()]);
    if (isCancelled()) return { missingCount: 0, deltaFailed: false };
    const rows = mergeRows(cached.rows, changed);
    if (changed.length > 0) emit(rows, startedAt);
    await writeClientListCache({ ...cached, rows, syncedAt: startedAt });

    // 건수가 다르면(다른 직원이 삭제 등) 또는 6시간이 지났으면 전체 재동기화
    const needsFull = (total !== null && total !== rows.length) || startedAt - cached.fullSyncedAt > FULL_RESYNC_INTERVAL_MS;
    if (!needsFull) return { missingCount: 0, deltaFailed: false };
  } catch (err) {
    console.warn('고객 목록 변경분 조회 실패 (캐시 목록 유지):', err);
    return { missingCount: 0, deltaFailed: true };
  }

  // 백그라운드 전체 재동기화: 화면은 현재 목록을 유지하다가 빠짐없이 받아졌을 때만 교체
  const full = await fullSync(isCancelled);
  if (full.missingCount === 0) emit(full.rows, full.startedAt);
  return { missingCount: 0, deltaFailed: false };
}
