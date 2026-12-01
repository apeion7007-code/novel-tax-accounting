export class TimeoutError extends Error {
  constructor(label: string, ms: number) {
    super(`${label} 응답이 ${Math.round(ms / 1000)}초 내에 오지 않았습니다.`);
    this.name = 'TimeoutError';
  }
}

/**
 * 서버 응답이 ms 안에 오지 않으면 TimeoutError로 실패시킵니다.
 * (Supabase 쿼리 빌더처럼 then만 있는 객체도 받을 수 있습니다)
 */
export function withTimeout<T>(task: PromiseLike<T>, ms: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new TimeoutError(label, ms)), ms);
  });
  return Promise.race([Promise.resolve(task), timeout]).finally(() => clearTimeout(timer));
}
