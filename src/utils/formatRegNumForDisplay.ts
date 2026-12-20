/**
 * 고객 목록 화면 표시용: 하이픈 없이 저장된 13자리 등록번호를 890528-5580013 형태로 보여 줌.
 * DB 값은 바꾸지 않으며, 13자리 숫자가 아닌 값(생년월일만 있는 경우 등)은 그대로 표시.
 */
export function formatRegNumForDisplay(value?: string | null): string {
  if (!value) return '-';
  const trimmed = String(value).trim();
  if (/^\d{13}$/.test(trimmed)) return `${trimmed.slice(0, 6)}-${trimmed.slice(6)}`;
  return trimmed || '-';
}
