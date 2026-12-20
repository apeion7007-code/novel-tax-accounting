import { useEffect, useRef } from 'react';
import { computeYouthReductionPeriod } from '../utils/taxReductionPeriod';

/**
 * 취업일이 입력·변경되면 "기존 감면명세서 적용기간"을 자동으로 채움.
 * - 두 칸이 모두 비어 있을 때만 채움 (이직자 등 이미 입력된 기간은 그대로 유지)
 * - 직전 취업일로 자동 계산된 값이 그대로 남아 있으면, 취업일 수정에 맞춰 다시 계산
 */
export function useAutoReductionPeriod(
  empDate: string | undefined,
  setRegForm: (updater: (prev: any) => any) => void
) {
  const lastEmpDate = useRef<string>('');

  useEffect(() => {
    const previousEmpDate = lastEmpDate.current;
    lastEmpDate.current = empDate || '';

    const period = computeYouthReductionPeriod(empDate);
    if (!period) return;
    const previousAuto = computeYouthReductionPeriod(previousEmpDate);

    setRegForm(prev => {
      const start = prev.taxReductionApplyDateStart || '';
      const end = prev.taxReductionApplyDateEnd || '';
      const isEmpty = !start && !end;
      const isPreviousAuto = !!previousAuto && start === previousAuto.start && end === previousAuto.end;
      if (!isEmpty && !isPreviousAuto) return prev;
      if (start === period.start && end === period.end) return prev;
      return { ...prev, taxReductionApplyDateStart: period.start, taxReductionApplyDateEnd: period.end };
    });
  }, [empDate]); // eslint-disable-line react-hooks/exhaustive-deps
}
