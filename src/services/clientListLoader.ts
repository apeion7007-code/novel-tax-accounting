import { supabase } from '../utils/supabaseClient';

/**
 * 고객 목록(Customer) 매핑에 실제로 쓰이는 Client 컬럼만 조회합니다.
 * select('*') 대비 전송량이 약 1/3로 줄어듭니다. (홈택스 비밀번호·계좌 등 목록에 불필요한 민감 컬럼 제외)
 */
export const CLIENT_LIST_COLUMNS = [
  'id', 'serial', 'createdAt', 'teamId', 'managerId', 'country', 'name', 'regNum', 'visa', 'company',
  'paybackProgress', 'taxReductionProgress', 'isMonthlyTenant', 'rectificationRequestDate',
  'additionalApplyDate', 'fee_performance', 'phone', 'consentStatus', 'arcImageUrl',
  'signatureImageUrl', 'visaExpireDate', 'isNextYearApply'
].join(',');

export const CLIENT_LIST_PAGE_SIZE = 1000;
const CONCURRENCY = 4;      // 동시에 보내는 요청 수 (다른 직원 접속까지 느려지지 않도록 제한)
const MAX_ATTEMPTS = 3;     // 페이지당 최대 시도 횟수

export interface ClientListLoadResult {
  total: number;
  loaded: number;
  failedPages: number[];
}

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

async function fetchPage(page: number): Promise<any[]> {
  const from = page * CLIENT_LIST_PAGE_SIZE;
  const { data, error } = await supabase
    .from('Client')
    .select(CLIENT_LIST_COLUMNS)
    .order('createdAt', { ascending: false })
    .order('id', { ascending: true }) // 동일 createdAt 간 순서 고정 → 페이지 경계에서 중복/누락 방지
    .range(from, from + CLIENT_LIST_PAGE_SIZE - 1);
  if (error) throw error;
  return (data || []) as any[];
}

async function fetchPageWithRetry(page: number): Promise<any[]> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await fetchPage(page);
    } catch (err) {
      if (attempt >= MAX_ATTEMPTS) throw err;
      console.warn(`Client page ${page} 실패 (${attempt}/${MAX_ATTEMPTS}), 재시도합니다:`, err);
      await sleep(1000 * attempt);
    }
  }
}

export async function fetchClientTotalCount(): Promise<number | null> {
  try {
    const { count, error } = await supabase
      .from('Client')
      .select('id', { count: 'exact', head: true });
    return !error && typeof count === 'number' ? count : null;
  } catch {
    return null;
  }
}

/**
 * Client 전체를 페이지 단위로 불러오며, 페이지가 도착하는 즉시 onPage로 전달합니다.
 * - 첫 페이지(최신 1,000명)를 가장 먼저 받아 화면을 빠르게 채웁니다.
 * - 나머지는 CONCURRENCY개씩 나눠 받고, 실패한 페이지는 재시도 후 failedPages로 보고합니다.
 */
export async function loadClientListProgressively(
  onPage: (page: number, rows: any[]) => void,
  isCancelled: () => boolean = () => false
): Promise<ClientListLoadResult> {
  const failedPages: number[] = [];
  let loaded = 0;

  const deliver = (page: number, rows: any[]) => {
    loaded += rows.length;
    if (!isCancelled()) onPage(page, rows);
  };

  const [total, firstPage] = await Promise.all([
    fetchClientTotalCount(),
    fetchPageWithRetry(0).catch(err => {
      console.warn('Client 첫 페이지 로드 실패:', err);
      failedPages.push(0);
      return null;
    })
  ]);
  if (firstPage) deliver(0, firstPage);

  if (total === null) {
    // 전체 건수를 모르면 마지막 페이지(1,000건 미만)가 나올 때까지 순서대로 받습니다.
    if (!firstPage || firstPage.length < CLIENT_LIST_PAGE_SIZE) {
      return { total: loaded, loaded, failedPages };
    }
    for (let page = 1; !isCancelled(); page++) {
      try {
        const rows = await fetchPageWithRetry(page);
        deliver(page, rows);
        if (rows.length < CLIENT_LIST_PAGE_SIZE) break;
      } catch (err) {
        console.warn(`Client page ${page} 최종 실패:`, err);
        failedPages.push(page);
        break;
      }
    }
    return { total: loaded, loaded, failedPages };
  }

  const totalPages = Math.ceil(total / CLIENT_LIST_PAGE_SIZE);
  let nextPage = 1;
  const worker = async () => {
    while (!isCancelled()) {
      const page = nextPage++;
      if (page >= totalPages) return;
      try {
        deliver(page, await fetchPageWithRetry(page));
      } catch (err) {
        console.warn(`Client page ${page} 최종 실패:`, err);
        failedPages.push(page);
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, Math.max(totalPages - 1, 0)) }, worker));

  return { total, loaded, failedPages: failedPages.sort((a, b) => a - b) };
}
