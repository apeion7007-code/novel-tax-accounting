/**
 * 중소기업 취업자(청년) 소득세 감면기간 계산 (조세특례제한법 제30조, 감면신청서 작성요령 기준)
 * - 시작일: 최초 취업일
 * - 종료일: 취업일로부터 5년이 되는 날이 속하는 달의 말일 (예: 2022-11-21 → 2027-11-30)
 * 노벨은 청년 고객만 처리하므로 항상 5년으로 계산합니다.
 */

const YOUTH_REDUCTION_YEARS = 5;

export interface ReductionPeriod {
  start: string; // YYYY-MM-DD
  end: string;   // YYYY-MM-DD
}

const pad = (n: number) => String(n).padStart(2, '0');

/** 취업일(YYYY-MM-DD)로 감면기간 계산. 날짜 형식이 아니면 null */
export function computeYouthReductionPeriod(empDate?: string | null): ReductionPeriod | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(empDate || '').trim());
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;

  const endYear = year + YOUTH_REDUCTION_YEARS;
  const lastDay = new Date(endYear, month, 0).getDate(); // 5년 뒤 취업월의 말일
  return {
    start: `${match[1]}-${match[2]}-${match[3]}`,
    end: `${endYear}-${pad(month)}-${pad(lastDay)}`
  };
}

/**
 * 엑셀 작성용 감면기간: 화면에 입력된 기존 감면명세서 적용기간이 있으면 그 값을 우선 사용하고
 * (이직자는 최초 신청서 기간을 그대로 적어야 함), 없으면 취업일로 계산
 */
export function resolveReductionPeriod(form: {
  taxReductionApplyDateStart?: string;
  taxReductionApplyDateEnd?: string;
  residentAddress?: string;
}): ReductionPeriod {
  const start = (form.taxReductionApplyDateStart || '').trim();
  const end = (form.taxReductionApplyDateEnd || '').trim();
  if (start && end) return { start, end };
  return computeYouthReductionPeriod(form.residentAddress) || { start, end };
}
