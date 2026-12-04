import { useEffect, useState } from "react";

// Fast reads should not announce a waiting state that immediately disappears.
export function useSlowBoxRequest(pending: boolean): boolean {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    setSlow(false);
    if (!pending) return;
    const timer = setTimeout(() => setSlow(true), 250);
    return () => clearTimeout(timer);
  }, [pending]);
  return pending && slow;
}
