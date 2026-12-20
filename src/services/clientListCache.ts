/**
 * 고객 목록(Client 목록용 컬럼)을 브라우저 IndexedDB에 저장해 두는 캐시.
 * 다음 로그인/새로고침 때 서버 응답을 기다리지 않고 즉시 화면에 표시하기 위해 사용합니다.
 * (홈택스 비밀번호·계좌 등 목록에 쓰지 않는 컬럼은 저장하지 않음, 로그아웃 시 삭제)
 */

const DB_NAME = 'novel-client-cache';
const STORE = 'clientList';
const RECORD_KEY = 'all';

export interface ClientListCacheRecord {
  columns: string;        // 저장 당시 조회 컬럼 목록 (바뀌면 캐시 무효)
  rows: any[];
  syncedAt: number;       // 마지막 동기화 시작 시각 (ms)
  fullSyncedAt: number;   // 마지막 전체 동기화 시각 (ms)
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      req.result.createObjectStore(STORE);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function run<T>(mode: IDBTransactionMode, action: (store: IDBObjectStore) => IDBRequest): Promise<T> {
  const db = await openDb();
  try {
    return await new Promise<T>((resolve, reject) => {
      const req = action(db.transaction(STORE, mode).objectStore(STORE));
      req.onsuccess = () => resolve(req.result as T);
      req.onerror = () => reject(req.error);
    });
  } finally {
    db.close();
  }
}

export async function readClientListCache(columns: string): Promise<ClientListCacheRecord | null> {
  try {
    const record = await run<ClientListCacheRecord | undefined>('readonly', store => store.get(RECORD_KEY));
    if (!record || record.columns !== columns || !Array.isArray(record.rows)) return null;
    return record;
  } catch (err) {
    console.warn('고객 목록 캐시 읽기 실패:', err);
    return null;
  }
}

export async function writeClientListCache(record: ClientListCacheRecord): Promise<void> {
  try {
    await run('readwrite', store => store.put(record, RECORD_KEY));
  } catch (err) {
    console.warn('고객 목록 캐시 저장 실패:', err);
  }
}

/** 목록 외 보조 데이터(예: 직원이 직접 수정한 고객 기록)를 같은 저장소에 읽고 쓰기 */
export async function readCacheEntry<T>(key: string): Promise<T | undefined> {
  try {
    return await run<T | undefined>('readonly', store => store.get(key));
  } catch (err) {
    console.warn(`캐시 항목(${key}) 읽기 실패:`, err);
    return undefined;
  }
}

export async function writeCacheEntry(key: string, value: unknown): Promise<void> {
  try {
    await run('readwrite', store => store.put(value, key));
  } catch (err) {
    console.warn(`캐시 항목(${key}) 저장 실패:`, err);
  }
}

/** 로그아웃 시 고객 목록과 보조 데이터를 모두 삭제 */
export async function clearClientListCache(): Promise<void> {
  try {
    await run('readwrite', store => store.clear());
  } catch (err) {
    console.warn('고객 목록 캐시 삭제 실패:', err);
  }
}
