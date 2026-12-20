/**
 * 신규 고객 등록 전, 같은 외국인등록번호로 이미 등록된 고객이 있는지 확인합니다.
 * (DB에는 하이픈 있는 값/없는 값이 섞여 있어 두 형태 모두 조회)
 */
import { supabase } from '../utils/supabaseClient';
import { withTimeout } from '../utils/withTimeout';

export interface ExistingClientMatch {
  id: string;
  serial: number;
  name: string;
  managerId: string | null;
  createdAt: string | null;
}

const CHECK_TIMEOUT_MS = 15000;

/**
 * @returns 일치하는 기존 고객 목록. 13자리 번호가 아니면 빈 배열,
 *          서버 오류·지연으로 확인하지 못하면 null
 */
export async function findClientsByRegNum(regNum: string): Promise<ExistingClientMatch[] | null> {
  const digits = String(regNum || '').replace(/\D/g, '');
  if (digits.length !== 13) return [];
  const hyphenated = `${digits.slice(0, 6)}-${digits.slice(6)}`;

  try {
    const { data, error } = await withTimeout(
      supabase
        .from('Client')
        .select('id, serial, name, managerId, createdAt')
        .or(`regNum.eq.${digits},regNum.eq.${hyphenated}`)
        .order('createdAt', { ascending: true })
        .limit(5),
      CHECK_TIMEOUT_MS,
      '중복 고객 확인'
    );
    if (error) throw error;
    return (data || []) as ExistingClientMatch[];
  } catch (err) {
    console.warn('중복 고객 확인 실패:', err);
    return null;
  }
}

export type DuplicateDecision = 'open-existing' | 'register-anyway' | 'cancel';

/** 기존 고객이 있을 때 직원에게 선택을 받음 (기존 고객 열기 / 그래도 새로 등록 / 취소) */
export function askDuplicateDecision(
  matches: ExistingClientMatch[],
  managerNameOf: (managerId: string | null) => string
): DuplicateDecision {
  const lines = matches.map(m => {
    const date = m.createdAt ? new Date(m.createdAt).toLocaleDateString('ko-KR') : '-';
    return `• 고유번호 #${m.serial}  ${m.name || '이름 없음'}  (담당: ${managerNameOf(m.managerId)}, 등록일: ${date})`;
  });

  const openExisting = window.confirm(
    '⚠️ 같은 외국인등록번호로 이미 등록된 고객이 있습니다.\n\n' +
    lines.join('\n') +
    '\n\n[확인] 기존 고객 정보 열기 (지금 입력한 내용은 저장되지 않습니다)\n[취소] 다른 선택하기'
  );
  if (openExisting) return 'open-existing';

  const registerAnyway = window.confirm(
    '그래도 새 고객으로 등록하시겠습니까?\n\n같은 사람이 두 번 등록되어 중복 고객이 생깁니다.\n\n[확인] 새로 등록  /  [취소] 저장 취소'
  );
  return registerAnyway ? 'register-anyway' : 'cancel';
}
